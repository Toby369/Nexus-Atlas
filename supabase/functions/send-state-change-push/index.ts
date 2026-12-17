import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";
import { zoneAlarmsForPush } from "../_shared/zoneAlarmCore.ts";
import { PLAN_LATE_HOURS, isPlanQuietHour } from "../_shared/planTrigger.ts";
import {
  ageDays,
  crvOf,
  stepIdea,
  stepIdeaRefined,
  type IdeaCandle,
  type IdeaLevels,
  type IdeaProgress,
  type IdeaState,
  type IdeaTransition,
  type InvalidTf,
} from "../_shared/ideaCore.ts";
import {
  HIDDEN_ZONE_PUSH_PCT,
  HIDDEN_ZONE_PUSH_REPEAT_DAYS,
  hiddenZonePushKey,
  hiddenZonePushText,
  hiddenZonesReached,
  type HiddenZone,
} from "../_shared/hiddenZoneCore.ts";
import {
  computeZoneHistory,
  timeframeFromLabel,
  ZONE_HISTORY_CANDLES,
  type ZoneCandle,
  type ZoneTimeframe,
} from "../_shared/zoneHistoryCore.ts";
import { trendRuleChange, type FeatureEmaRow } from "../_shared/trendRuleCore.ts";

// Push-Benachrichtigung bei Zustandswechsel (Nutzer-Wunsch: "ich moechte
// sowas [grosse Bewegungen] davor oder waehrend dessen als Signal
// bekommen", dann explizit "kann nexus auch push Nachricht senden?" ->
// "ja bauen").
//
// Quellcode liegt seit 15.10.2026 im Repo (supabase/functions/
// send-state-change-push/index.ts, Stand Version 16 + Erklaerungen).
//
// Trigger-Logik bewusst simpel gehalten (kein separates "letzter Push"-
// Tracking noetig): vergleicht die JUENGSTEN ZWEI market_states-Zeilen.
// Unterscheiden sich overall_state UND die neuere ist gerichtet (BULLISH/
// BEARISH), wird gepusht. Das ist von selbst idempotent -- sobald sich der
// Zustand nicht mehr aendert, sind die juengsten zwei Zeilen irgendwann
// identisch, kein wiederholter Push fuer denselben Wechsel. Per Cron 3 Min
// nach compute-market-state-every-15-min versetzt, damit die frische Zeile
// sicher schon geschrieben ist.
//
// Umsetzungsplan Phase 2 (05.09.2026): zwei zusaetzliche, unabhaengige
// Crossing-Checks nach demselben Muster -- jeder feuert nur beim
// UEBERSCHREITEN einer Schwelle (Vergleich der juengsten zwei Zeilen), nie
// "solange druber":
//   1) Einstiegsfilter-Uebergang: dieselbe 4h-Struktur-Regel wie lib/
//      entryFilter.ts (hier dupliziert, weil Edge Functions das Next.js-
//      Repo nicht importieren koennen).
//   2) Risiko-Faktoren: jeder Eintrag, der in der neuesten risk_factors-
//      Liste steht, aber NICHT in der vorherigen, loest eine eigene
//      Meldung aus. Warnende Muster werden seit 12.09.2026 separat auf
//      Pattern-NAME-Ebene behandelt.
//
// 11.12.2026 (Toby): Zustandswechsel und Einstiegsfilter-Uebergang pushen
// nicht mehr (kein messbarer Nutzen). Ersatz: Trend-Regel-Push, sobald sich
// die erlaubte Seite (EMA-Regel 1h + 4h) aendert, siehe trendRuleEvents.
//
// Body { test: true }: sendet sofort eine feste Test-Nachricht.
//
// Body { custom: { title, body, url?, explanation?, kind? } }: andere
// Scheduler (youtube-monitor-scheduler, System-Briefing ueber lib/push im
// Next.js-Repo) senden ihr eigenes Ereignis direkt. explanation/kind seit
// 15.10.2026 optional; ohne explanation wird eine Standard-Erklaerung je
// Absender gewaehlt (siehe customExplanation).
//
// 12.09.2026: Confidence-Schwelle beim Zustandswechsel (muss mit
// DIRECTIONAL_LABEL_CONFIDENCE_THRESHOLD in lib/marketStateSummary.ts
// uebereinstimmen); warnende Muster mit konkretem Namen statt Sammel-Flag.
// 02.10.2026 / 12.10.2026: Regime-Wechsel je Zeitrahmen 1h/4h/1D, Dedupe
// ueber regime_change_pushes_sent.
// 03.10.2026: Wirtschaftsdaten 60 und 15 Min vorher + Ergebnis, Dedupe ueber
// news_warning_pushes_sent (Stufe im mark_id kodiert).
//
// 15.10.2026 (Toby: "wenn ich auf die Nachricht tippe, moechte ich eine
// kurze Erklaerung sehen! bei jeder push Nachricht"): jede Nachricht wird
// mit Erklaerung und Messwerten in push_messages gespeichert. Die Push-URL
// zeigt auf /mitteilung/<id> (Next.js-Seite app/mitteilung/[id]/page.tsx).
// Schlaegt das Speichern fehl, geht die Push trotzdem raus (alte URL).

const VAPID_PUBLIC_KEY =
  "BJWQ6WGvi9OMy_YswlA_Y9c6_SaLl-Werw94zsEZXWyKIy5el8lXl44k0MXmtIAlVx5nxf_bSeLaTOn4Fkkn20A";
const VAPID_SUBJECT = "mailto:nexus-atlas@example.com";

// 16.10.2026 (Toby: Test-Push kam nicht an, obwohl FCM sie angenommen hat):
// web-push schickt sonst mit Urgency "normal" -- Android haelt solche
// Nachrichten im Energiesparmodus (Doze) zurueck, bis das Geraet aufwacht.
// "high" stellt sofort zu. TTL 6 h: aeltere Marktmeldungen sind ohnehin
// ueberholt, statt bis zu 4 Wochen (Standard) nachgeliefert zu werden.
const PUSH_OPTIONS = { urgency: "high" as const, TTL: 6 * 60 * 60 };

// Die vier UEBRIGEN Risiko-Faktoren aus compute-market-state
// ("warning_pattern" wird separat ueber market_states.patterns behandelt).
const RISK_FACTOR_LABELS_DE: Record<string, string> = {
  low_mtf_alignment: "Zeitrahmen uneins -- niedriges MTF-Alignment",
  funding_crowding: "Funding-Extrem -- Crowding-Risiko",
  basis_crowding: "Basis/Perpetual-Praemie extrem -- Crowding-Risiko",
  elevated_volatility: "Erhöhte Volatilität (ATR ueber P90)",
};

const RISK_FACTOR_EXPLANATIONS_DE: Record<string, string> = {
  low_mtf_alignment:
    "Die Marktstruktur im 1h-, 4h- und Tageschart zeigt in verschiedene Richtungen (weniger als 60 % des Gewichts einig). In solchen Phasen drehen Bewegungen oft schnell, Ausbrüche scheitern häufiger. Kein Richtungssignal, sondern ein Hinweis auf erhöhte Umkehr- und Seitwärtsgefahr.",
  funding_crowding:
    "Funding ist die Gebühr, die Long- und Short-Trader bei Perpetual-Futures alle 8 Stunden untereinander zahlen. Ist sie extrem hoch (über 0,05 % je 8 h), sind sehr viele mit Hebel long. Fällt der Kurs, müssen sie verkaufen und beschleunigen den Fall. Extrem negativ heisst dasselbe für Shorts (Squeeze-Gefahr nach oben).",
  basis_crowding:
    "Die Basis ist der Abstand zwischen dem Perpetual-Futures-Preis (Binance) und dem Spot-Preis. Liegt der Futures-Preis mehr als 0,15 % über Spot, zahlen viele Trader einen Aufschlag, um mit Hebel long zu sein (Crowding). Fällt der Kurs, werden diese Longs zwangsweise geschlossen und können den Fall beschleunigen. Unter −0,15 % gilt dasselbe für Shorts. Normal sind bei BTC etwa −0,03 bis −0,06 %.",
  elevated_volatility:
    "Die durchschnittliche Schwankung einer 1h-Kerze (ATR) liegt über 1 % des Preises, also über dem obersten Zehntel der Normalwerte. Bewegungen sind grösser und schneller als üblich, Stopps werden leichter erreicht. Positionsgrösse und Stopp-Abstand anpassen.",
};

// Muster, die zwar erkannt und im Lagebild angezeigt werden, aber keinen Push
// ausloesen (kein belegter Vorhersagewert).
const SILENT_PATTERNS = new Set(["Fragile Bullish"]);

// Was die warnenden Muster aus compute-market-state bedeuten.
const PATTERN_EXPLANATIONS_DE: Record<string, string> = {
  "Bullish Confirmation":
    "Drei unabhängige Blickwinkel zeigen gleichzeitig nach oben: Marktstruktur, Orderflow (mehr aggressive Käufe als Verkäufe) und neu aufgebaute Positionen (Open Interest). Das ist eine Bestätigung, kein Einstiegssignal.",
  "Fragile Bullish":
    "Der Chart sieht bullisch aus (höhere Hochs und Tiefs), aber im Orderflow verkaufen die aggressiven Händler mehr, als sie kaufen. Der Anstieg ist dadurch schlecht abgestützt und kann leichter kippen.",
  "Distribution Warning":
    "Der Preis steht nahe am Hoch der letzten 20 Stunden, gleichzeitig fällt der Orderflow. Typisch, wenn grosse Teilnehmer in die Stärke hinein verkaufen. Häufig ein Warnzeichen vor einem Rücksetzer.",
  Capitulation:
    "RSI unter 30, fallender Orderflow und viele Zwangsliquidationen im Verhältnis zum Open Interest. Das ist eine Ausverkaufsphase. Sie kann kurz vor einem Boden stehen, aber auch weiterlaufen. Nicht ins fallende Messer greifen.",
  "Short Squeeze":
    "Kleinanleger sind überwiegend short, grosse Trader long, und das Open Interest steigt. Steigt der Kurs, müssen die Shorts zurückkaufen und können den Anstieg beschleunigen.",
};

// Duplikat von REGIME_LABELS in lib/marketRegime.ts (Next.js-Repo).
const REGIME_LABELS_DE: Record<string, string> = {
  HIGH_VOLA_REVERSION: "Hohe Volatilität / Reversion",
  TREND_EXPANSION_BULLISH: "Trendausweitung (bullisch)",
  TREND_EXPANSION_BEARISH: "Trendausweitung (bärisch)",
  TREND_FORMING_BULLISH: "Trendbildung (bullisch)",
  TREND_FORMING_BEARISH: "Trendbildung (bärisch)",
  VOLA_SQUEEZE_RANGING: "Volatilitäts-Squeeze / Seitwärts",
  UNRESOLVED_NEUTRAL: "Unklar / kein Regime",
};

// Kurzer Text in der Push selbst (nur die "vor einem Ausbruch"-Regimes).
// 20.10.2026 (Toby: "Richtung zeigt baerisch, ADX aber noch unter der
// Schwelle...?"): inhaltlich stimmte es, las sich aber wie ein Widerspruch.
// Jetzt in Klartext: was sich bildet und ab wann es bestaetigt ist.
const REGIME_NOTE_DE: Record<string, string> = {
  VOLA_SQUEEZE_RANGING:
    "Kaum Trend und eng zusammengezogene Bollinger-Bänder: Der Markt sammelt Energie, ein Ausbruch ist möglich, die Richtung ist offen.",
  TREND_FORMING_BULLISH:
    "Ein Aufwärtstrend bildet sich, ist aber noch nicht bestätigt: Die Trendstärke (ADX) liegt noch unter 25. Steigt sie darüber, gilt der Trend als bestätigt.",
  TREND_FORMING_BEARISH:
    "Ein Abwärtstrend bildet sich, ist aber noch nicht bestätigt: Die Trendstärke (ADX) liegt noch unter 25. Steigt sie darüber, gilt der Trend als bestätigt.",
};

// Ausfuehrliche Erklaerung je Regime fuer die Mitteilungs-Seite.
const REGIME_EXPLANATION_DE: Record<string, string> = {
  HIGH_VOLA_REVERSION:
    "Sehr grosse Schwankungen, der Preis ist weit vom Durchschnitt entfernt. In solchen Phasen laufen Bewegungen oft zurück (Reversion). Ausbrüche sind unzuverlässig, Stopps brauchen mehr Abstand.",
  TREND_EXPANSION_BULLISH:
    "Ein bestätigter Aufwärtstrend (ADX über 25) gewinnt an Stärke. Rücksetzer werden in dieser Phase meist gekauft. Gegen den Trend zu handeln ist riskant.",
  TREND_EXPANSION_BEARISH:
    "Ein bestätigter Abwärtstrend (ADX über 25) gewinnt an Stärke. Erholungen werden in dieser Phase meist verkauft. Gegen den Trend zu handeln ist riskant.",
  TREND_FORMING_BULLISH:
    "Die Richtung zeigt nach oben, die Trendstärke (ADX) liegt aber noch unter 25. Ein Trend bildet sich vielleicht, ist aber noch nicht bestätigt und kann wieder zerfallen.",
  TREND_FORMING_BEARISH:
    "Die Richtung zeigt nach unten, die Trendstärke (ADX) liegt aber noch unter 25. Ein Trend bildet sich vielleicht, ist aber noch nicht bestätigt und kann wieder zerfallen.",
  VOLA_SQUEEZE_RANGING:
    "Wenig Trend und eng zusammengezogene Bollinger-Bänder: Der Markt sammelt Energie. Auf solche Phasen folgt oft ein grösserer Ausbruch, die Richtung ist aber offen. Erst den Ausbruch abwarten.",
  UNRESOLVED_NEUTRAL:
    "Keine der Regeln passt eindeutig: weder klarer Trend noch Squeeze noch extreme Volatilität. Der Markt hat gerade keine klare Phase.",
};

// 21.10.2026 (Toby): 1h-Regime-Wechsel nicht mehr pushen -- sie wechselten
// am haeufigsten (9 von 26 Pushes in einer Woche) und Chrome entzieht
// Seiten mit vielen, selten angetippten Mitteilungen die Erlaubnis.
const REGIME_TIMEFRAMES: { interval: string; label: string }[] = [
  { interval: "4h", label: "4h" },
  { interval: "1d", label: "1D" },
];

const REGIME_SYMBOL = "BTCUSDT";
const REGIME_EXCHANGE = "binance";
const DISPLAY_ZONE = "Europe/Zurich";

async function fetchLatestRegimeRows(
  supabase: ReturnType<typeof createClient>,
  interval: string
): Promise<MarketStateMatrixRow[] | null> {
  const query = interval === "1h"
    ? supabase
        .from("market_state_matrix")
        .select("regime, timestamp_utc, adx_14")
        .eq("symbol", REGIME_SYMBOL)
        .eq("interval", interval)
    : supabase
        .rpc("compute_market_state_matrix_series", {
          p_symbol: REGIME_SYMBOL,
          p_interval: interval,
          p_exchange: REGIME_EXCHANGE,
        })
        .select("regime, timestamp_utc, adx_14");
  const { data, error } = await query.order("timestamp_utc", { ascending: false }).limit(2);
  if (error) {
    console.error(`Regime-Fetch ${interval} fehlgeschlagen:`, error.message);
    return null;
  }
  return (data ?? []) as unknown as MarketStateMatrixRow[];
}

// Kerze als Zeitspanne in Schweizer Ortszeit (20.10.2026: "Kerze 12:00" war
// unklar -- gemeint ist die 1h-Kerze 12:00-13:00, gemeldet nach ihrem
// Schluss). 1h: nur Uhrzeit, 4h: Datum + Uhrzeit, 1D: nur Datum.
const INTERVAL_MS: Record<string, number> = { "1h": 3_600_000, "4h": 4 * 3_600_000 };

function candleLabel(interval: string, timestampUtc: string): string {
  const d = new Date(timestampUtc);
  const date = new Intl.DateTimeFormat("de-CH", { timeZone: DISPLAY_ZONE, day: "2-digit", month: "2-digit" }).format(d);
  const time = (t: Date) =>
    new Intl.DateTimeFormat("de-CH", { timeZone: DISPLAY_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(t);
  if (interval === "1d") return `Tageskerze ${date}`;
  const end = new Date(d.getTime() + (INTERVAL_MS[interval] ?? 3_600_000));
  const span = `${time(d)}–${time(end)}`;
  if (interval === "4h") return `4h-Kerze ${date} ${span}`;
  return `1h-Kerze ${span}`;
}

// Abschnitt 4 -- Wirtschaftsdaten-Vorwarnung + Ergebnis.
const ZONE_US = "America/New_York";
const MINUTE_MS = 60 * 1000;

interface NewsMarkDef {
  markId: string;
  warningId: string;
  eventKeys: string[];
  zeit: string; // 'HH:mm' Wanduhrzeit in ZONE_US
}

const NEWS_MARKS: NewsMarkDef[] = [
  { markId: "macro830", warningId: "macro", eventKeys: ["cpi", "pce", "nfp"], zeit: "08:30" },
  { markId: "fomc1400", warningId: "fomc", eventKeys: ["fomc"], zeit: "14:00" },
];

// Vorwarn-Stufen vor dem Termin -- windowMin > 15 (Cron-Intervall), damit
// jede Stufe garantiert von einem Lauf erfasst wird.
const PRE_EVENT_STAGES: { stage: string; offsetMin: number; windowMin: number }[] = [
  { stage: "t60", offsetMin: 60, windowMin: 20 },
  { stage: "t15", offsetMin: 15, windowMin: 20 },
];

// Datenbank-Speicher, siehe Abschnitt 6 im Handler und CLAUDE.md.
const DB_LIMIT_MB = 500;
const DB_WARN_MB = 400;
const DB_CRITICAL_MB = 450;

// Ergebnis seit 14.10.2026 aus den News statt FRED: die Next.js-Route
// /api/economic-result/generate fasst die ersten Schlagzeilen per KI
// zusammen und speichert sie in economic_event_results. Nach 6h ohne
// Schlagzeilen wird aufgegeben.
const RESULT_MAX_WAIT_MS = 6 * 60 * MINUTE_MS;
const APP_URL = Deno.env.get("NEXUS_APP_URL") ?? "https://nexus-atlas-zeta.vercel.app";
const BIAS_DE: Record<string, string> = { bullish: "🟢 bullisch", bearish: "🔴 bärisch", neutral: "⚪ neutral" };

// Duplikat von EVENT_HIGHER_MEANS_BEARISH in lib/economicCalendar.ts.
const EVENT_HIGHER_MEANS_BEARISH: Record<string, boolean> = {
  cpi: true,
  pce: true,
  nfp: true,
  fomc: true, // Zinserhöhung = bärisch, Zinssenkung = bullisch
};

function legendeText(eventKey: string): string {
  const bearishIfUp = EVENT_HIGHER_MEANS_BEARISH[eventKey] ?? true;
  return bearishIfUp
    ? "↑ höher als erwartet → 🔴 bärisch für BTC · ↓ tiefer → 🟢 bullisch für BTC"
    : "↑ höher als erwartet → 🟢 bullisch für BTC · ↓ tiefer → 🔴 bärisch für BTC";
}

// Kurzfassung von lib/economicCalendar.ts::ECONOMIC_EVENT_INTERPRETATION.
const NEWS_INTERPRETATION_DE: Record<string, string> = {
  cpi: "Höher als erwartet oft belastend für Risikoassets wie BTC, niedriger oft umgekehrt.",
  pce: "Fed-bevorzugtes Inflationsmaß — Reaktion meist ähnlich wie CPI.",
  nfp: "Starke Beschäftigungsdaten oft belastend (straffere Fed erwartet), schwache oft umgekehrt.",
  fomc: "Zinsentscheid + Ausblick bewegen Risikoassets oft stärker als andere Termine.",
};

// Was der Termin ist (fuer die Mitteilungs-Seite).
const NEWS_WHAT_DE: Record<string, string> = {
  cpi: "Der US-Verbraucherpreisindex (CPI) misst die Inflation. Er entscheidet mit, ob die US-Notenbank die Zinsen senkt oder hoch hält.",
  pce: "Der PCE-Preisindex ist das Inflationsmass, auf das die US-Notenbank (Fed) am meisten schaut.",
  nfp: "Der US-Arbeitsmarktbericht (Non-Farm Payrolls) zeigt, wie viele Stellen geschaffen wurden. Ein starker Arbeitsmarkt spricht eher gegen Zinssenkungen.",
  fomc: "Die US-Notenbank (Fed) gibt ihren Zinsentscheid bekannt, danach folgt die Pressekonferenz.",
};

interface EconomicEventRow {
  event_key: string;
  label: string;
  event_date: string; // 'YYYY-MM-DD'
  typical_time_et: string | null;
}

interface NewsPushSentRow {
  warning_id: string;
  mark_id: string;
  event_date: string;
}

interface EconomicResultRow {
  bias: string;
  summary: string;
}

/** Wanduhrzeit `HH:mm` an `dateStr` (`YYYY-MM-DD`) in `zone` -> UTC-Millisekunden. */
function zonedWallTimeToUtc(dateStr: string, hhmm: string, zone: string): number {
  const naiveUtc = Date.parse(`${dateStr}T${hhmm}:00Z`);
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(dtf.formatToParts(naiveUtc).map((p) => [p.type, p.value]));
  const asIfUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
  const offsetMs = asIfUtc - naiveUtc;
  return naiveUtc - offsetMs;
}

interface PushSubRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

interface WarningPattern {
  name: string;
  note: string;
}

interface FactorEntry {
  value: -1 | 0 | 1 | null;
  basis: Record<string, unknown>;
}

interface MarketStateRow {
  overall_state: string;
  confidence: number;
  score: number;
  timestamp_utc: string;
  mtf_alignment: { timeframes?: Record<string, -1 | 0 | 1>; alignment_pct?: number } | null;
  risk_factors: string[] | null;
  patterns: WarningPattern[] | null;
  factors: Record<string, FactorEntry> | null;
}

interface MarketStateMatrixRow {
  regime: string | null;
  timestamp_utc: string;
  adx_14: number | string | null;
}

// Eine Push-Nachricht samt Erklaerung fuer die Mitteilungs-Seite.
interface PushEvent {
  kind: string;
  title: string;
  body: string;
  explanation: string;
  details?: string[];
  // Weiterfuehrender Link auf der Mitteilungs-Seite (z.B. Report).
  link?: string | null;
}

function fmtNum(value: unknown, digits: number): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "–";
  return n.toLocaleString("de-CH", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function directionWord(v: -1 | 0 | 1 | null): string {
  return v === 1 ? "bullisch" : v === -1 ? "bärisch" : v === 0 ? "neutral" : "keine Daten";
}

// Standard-Erklaerung fuer custom-Pushes ohne eigene explanation.
function customExplanation(title: string): { kind: string; explanation: string } {
  if (title.includes("YouTube")) {
    return {
      kind: "youtube",
      explanation:
        "Der YouTube-Monitor schaut jeden Morgen, welche neuen Videos die beobachteten Krypto-Kanäle veröffentlicht haben, und fasst ihre Einschätzung zusammen (bullisch, bärisch, neutral). Die Nachricht zeigt, ob sich die Kanäle einig sind. Das ist ein Stimmungsbild aus Meinungen, keine Marktmessung, und eignet sich eher als Gegencheck.",
    };
  }
  if (title.startsWith("BTC ·") || title.includes("Briefing")) {
    return {
      kind: "briefing",
      explanation:
        "Das System-Briefing ist die automatische Lageeinschätzung zu den eingestellten Zeiten. Es fasst Marktlage, Struktur, Orderflow, Termine und Risiken zusammen. Die Nachricht zeigt nur die Kernaussage, das ganze Briefing steht im Dashboard.",
    };
  }
  return {
    kind: "custom",
    explanation: "Automatische Meldung aus Nexus Atlas. Die Einzelheiten stehen im Dashboard.",
  };
}

async function sendToAll(
  supabase: ReturnType<typeof createClient>,
  subs: PushSubRow[],
  payload: Record<string, unknown>
): Promise<{ sent: number; removed: number; failed: number }> {
  let sent = 0;
  let removed = 0;
  let failed = 0;
  const body = JSON.stringify(payload);

  for (const sub of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        body,
        PUSH_OPTIONS
      );
      sent++;
    } catch (err) {
      // 404/410 = Browser hat die Subscription selbst beendet -- Zeile
      // aufraeumen. Alle anderen Fehler werden nur gezaehlt.
      const status = (err as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) {
        await supabase.from("push_subscriptions").delete().eq("id", sub.id);
        removed++;
      } else {
        failed++;
      }
    }
  }

  return { sent, removed, failed };
}

// Speichert die Nachricht mit Erklaerung und schickt sie mit einem Link auf
// /mitteilung/<id>. Ohne gespeicherte Zeile geht sie mit dem alten Link raus.
async function sendEvent(
  supabase: ReturnType<typeof createClient>,
  subs: PushSubRow[],
  ev: PushEvent
): Promise<{ sent: number; removed: number; failed: number }> {
  const link = ev.link && ev.link !== "/" ? ev.link : null;
  const { data, error } = await supabase
    .from("push_messages")
    .insert({
      kind: ev.kind,
      title: ev.title,
      body: ev.body,
      explanation: ev.explanation,
      details: ev.details ?? [],
      link_url: link,
    })
    .select("id")
    .single();
  if (error) console.error("push_messages insert:", error.message);
  const url = data?.id ? `/mitteilung/${data.id}` : link ?? "/";
  return await sendToAll(supabase, subs, { title: ev.title, body: ev.body, url });
}

async function riskFactorDetails(
  supabase: ReturnType<typeof createClient>,
  factor: string,
  latest: MarketStateRow
): Promise<string[]> {
  const f = latest.factors ?? {};
  if (factor === "basis_crowding") {
    const b = f.basis?.basis ?? {};
    return [
      `Basis: ${fmtNum(b.basis_pct, 3)} % (Schwelle ±0,15 %)`,
      `Futures (Binance-Perpetual, 1h-Schluss): ${fmtNum(b.close_price, 0)} $`,
      `Spot: ${fmtNum(b.spot_price, 0)} $`,
    ];
  }
  if (factor === "funding_crowding") {
    const rate = Number(f.funding?.basis?.avg_current_rate);
    return [
      `Funding (Mittel über die Börsen): ${Number.isFinite(rate) ? fmtNum(rate * 100, 4) : "–"} % je 8 h (Schwelle ±0,05 %)`,
    ];
  }
  if (factor === "low_mtf_alignment") {
    const mtf = latest.mtf_alignment ?? {};
    const tfs = Object.entries(mtf.timeframes ?? {})
      .map(([tf, v]) => `${tf.toUpperCase()} ${directionWord(v)}`)
      .join(", ");
    return [`Einigkeit: ${fmtNum(mtf.alignment_pct, 0)} % (Schwelle 60 %)`, tfs ? `Struktur: ${tfs}` : ""].filter(Boolean);
  }
  if (factor === "elevated_volatility") {
    const { data } = await supabase
      .from("market_features")
      .select("atr_14, close_price")
      .eq("symbol", "BTCUSDT")
      .eq("interval", "1h")
      .order("candle_open_time", { ascending: false })
      .limit(1)
      .maybeSingle();
    const atr = Number(data?.atr_14);
    const close = Number(data?.close_price);
    return Number.isFinite(atr) && Number.isFinite(close) && close > 0
      ? [`ATR (1h): ${fmtNum(atr, 0)} $ = ${fmtNum((atr / close) * 100, 2)} % des Preises (Schwelle 1 %)`]
      : [];
  }
  return [];
}

// Zonen mit Gedaechtnis, Phase 4 (Toby 21.11.2026): Ergebnis-Alarme fuer
// gedrehte eigene Zonen. Laeuft nur im ersten Lauf nach einem Kerzenschluss
// (Minute 3 der Stunde): 1h jede Stunde, 4h um 0/4/8/12/16/20 UTC, 1D um
// 0 UTC. Ausgewertet werden Ereignisse, die mit einer der letzten 3 Kerzen
// entschieden wurden (faengt einen ausgefallenen Lauf auf); Dedupe ueber
// push_messages (kind "zone", Schluessel in details[0]). Abfragen: own_zones,
// je faellige Zeiteinheit 1 Kerzen-Abfrage, 1 Dedupe-Abfrage.
const ZONE_TF_MS: Record<ZoneTimeframe, number> = { "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 };
const ZONE_LOOKBACK_CANDLES = 3;
const ZONE_EXPLANATION =
  "Eine deiner Zonen aus AutarkTrade wurde gebrochen und hat seither die Rolle getauscht (Unterstützung ↔ Widerstand). " +
  "Nexus meldet nach dem Schluss der Zeiteinheit der Zone, was dort passiert ist: Retest abgelehnt (Schluss blieb auf der neuen Seite), " +
  "Fehlausbruch (kurz zurück, wieder abgelehnt) oder akzeptiert (Bruch bestätigt, Rolle wieder getauscht). " +
  "Gezählt werden Schlusskurse; ein Bruch braucht zwei Schlüsse in Folge oder drei Kerzen ohne Rückkehr. Das ist eine Erinnerung, keine Vorhersage.";

function dueZoneTimeframes(nowMs: number): ZoneTimeframe[] {
  const d = new Date(nowMs);
  if (d.getUTCMinutes() >= 15) return [];
  const due: ZoneTimeframe[] = ["1h"];
  if (d.getUTCHours() % 4 === 0) due.push("4h");
  if (d.getUTCHours() === 0) due.push("1d");
  return due;
}

async function zoneAlarmEvents(supabase: ReturnType<typeof createClient>, nowMs: number): Promise<PushEvent[]> {
  const due = dueZoneTimeframes(nowMs);
  if (due.length === 0) return [];
  const { data: zones, error: zonesError } = await supabase.from("own_zones").select("price, price_low, price_high, label, created_at");
  if (zonesError || !zones) {
    if (zonesError) console.error("own_zones:", zonesError.message);
    return [];
  }
  const wanted = (zones as { price: number; price_low: number | null; price_high: number | null; label: string | null; created_at: string | null }[])
    .map((z) => ({
      low: Number(z.price_low ?? z.price),
      high: Number(z.price_high ?? z.price),
      label: z.label,
      createdAt: z.created_at,
      tf: timeframeFromLabel(z.label),
    }))
    .filter((z): z is typeof z & { tf: ZoneTimeframe } => z.tf !== null && due.includes(z.tf));
  if (wanted.length === 0) return [];

  const candlesByTf = new Map<ZoneTimeframe, ZoneCandle[]>();
  for (const tf of new Set(wanted.map((z) => z.tf))) {
    const { data, error } = await supabase
      .from("candles")
      .select("open_time, open, high, low, close")
      .eq("exchange", "binance")
      .eq("symbol", "BTCUSDT")
      .eq("interval", tf)
      .order("open_time", { ascending: false })
      .limit(ZONE_HISTORY_CANDLES + 1);
    if (error || !data) {
      if (error) console.error(`candles ${tf}:`, error.message);
      continue;
    }
    const closed = (data as { open_time: string; open: number; high: number; low: number; close: number }[])
      .map((r) => ({ openTime: r.open_time, open: Number(r.open), high: Number(r.high), low: Number(r.low), close: Number(r.close) }))
      .filter((c) => new Date(c.openTime).getTime() + ZONE_TF_MS[tf] <= nowMs)
      .slice(0, ZONE_HISTORY_CANDLES)
      .reverse();
    if (closed.length > ZONE_LOOKBACK_CANDLES) candlesByTf.set(tf, closed);
  }

  const alarms = wanted.flatMap((z) => {
    const c = candlesByTf.get(z.tf);
    if (!c) return [];
    const since = c[c.length - ZONE_LOOKBACK_CANDLES].openTime;
    return zoneAlarmsForPush(computeZoneHistory(c, z.low, z.high, z.tf), z, since, z.createdAt);
  });
  if (alarms.length === 0) return [];

  const { data: sentRows } = await supabase
    .from("push_messages")
    .select("details")
    .eq("kind", "zone")
    .gte("created_at", new Date(nowMs - 7 * 24 * 60 * MINUTE_MS).toISOString());
  const sentKeys = new Set(
    ((sentRows ?? []) as { details: unknown }[]).map((r) => (Array.isArray(r.details) ? String(r.details[0]) : ""))
  );
  return alarms
    .filter((a) => !sentKeys.has(a.key))
    .map((a) => ({
      kind: "zone",
      title: `Nexus Atlas — ${a.title}`,
      body: a.body,
      explanation: ZONE_EXPLANATION,
      details: a.details,
    }));
}

// Tagesplan-Ideen ohne Zeitverfall (Toby 06.12.2026, umgebaut 13.12.2026):
// Jede Idee auf dem Plan steht in plan_ideas und wird hier an den
// abgeschlossenen 15m-Kerzen weitergerechnet (_shared/ideaCore.ts), auch
// Tage nach ihrem Plan. Pushes bei: ausgeloest (Einstieg beruehrt), verpasst
// (Ziel vor dem Einstieg), ungueltig (Ungueltig-Marke vor dem Einstieg).
// Gestrichene Ideen streicht Toby selbst: kein Push.
// Ruhezeit vorlaeufig aus (Toby 07.12.2026); eingeschaltet 23-4 Uhr: nachts
// wird nicht gerechnet, danach kommt nur, was hoechstens PLAN_LATE_HOURS alt ist.
// Abfragen je Lauf: 1 (keine offene Idee) bis 3; bei "unklar" eine mehr.
// Geschrieben wird nur bei einem Wechsel oder wenn der Stand > 6 h alt ist.
const PLAN_IDEA_EXPLANATION =
  "Du hast diese Idee in deinen Tagesplan geschrieben. Der Preis hat jetzt deinen Einstieg berührt. " +
  "Nexus prüft nur den Preis, nicht deine Bestätigung: Schau auf den Chart, ob sie da ist, bevor du einsteigst. " +
  "Kommt sie nicht, ist das auch ein Ergebnis. Danach wertet Nexus die Idee weiter aus (Ziel oder Stop zuerst), ohne Zeitgrenze.";
const PLAN_IDEA_END_EXPLANATION =
  "Ideen haben keinen Zeitverfall. Sie enden durch den Markt oder wenn du sie streichst. " +
  "Verpasst: Der Kurs hat das Ziel erreicht, bevor er deinen Einstieg berührt hat. Die Richtung stimmte, der Einstieg war zu ehrgeizig. " +
  "Ungültig: Eine Kerze hat jenseits deiner Ungültig-Marke geschlossen, bevor der Einstieg kam. " +
  "Beides zählt in der Bilanz unter „Offene Ideen“ im Tagesplan.";
const IDEA_SAVE_EVERY_MS = 6 * 60 * MINUTE_MS;

interface IdeaRow {
  id: string;
  plan_date: string;
  letter: string;
  dir: "long" | "short";
  idea: string;
  entry: number;
  stop: number;
  target: number;
  invalid_at: number | null;
  invalid_tf: InvalidTf;
  set_at: string;
  state: IdeaState;
  evaluated_until: string;
  last_close: number | null;
  triggered_at: string | null;
  resolved_at: string | null;
  r: number | null;
  mfe_r: number | null;
}

async function loadIdeaCandles(
  supabase: ReturnType<typeof createClient>,
  interval: "15m" | "1m",
  fromMs: number,
  toMs: number | null,
  limit: number
): Promise<IdeaCandle[] | null> {
  let q = supabase
    .from("candles")
    .select("open_time, open, high, low, close")
    .eq("exchange", "binance")
    .eq("symbol", "BTCUSDT")
    .eq("interval", interval)
    .gte("open_time", new Date(fromMs).toISOString());
  if (toMs !== null) q = q.lt("open_time", new Date(toMs).toISOString());
  const { data, error } = await q.order("open_time", { ascending: true }).limit(limit);
  if (error) {
    console.error(`candles ${interval} (Ideen):`, error.message);
    return null;
  }
  return ((data ?? []) as { open_time: string; open: number; high: number; low: number; close: number }[]).map((r) => ({
    openTime: new Date(r.open_time).toISOString(),
    open: Number(r.open),
    high: Number(r.high),
    low: Number(r.low),
    close: Number(r.close),
  }));
}

async function planIdeaEvents(supabase: ReturnType<typeof createClient>, nowMs: number): Promise<PushEvent[]> {
  if (isPlanQuietHour(nowMs)) return [];
  const { data: rowsRaw, error } = await supabase
    .from("plan_ideas")
    .select(
      "id, plan_date, letter, dir, idea, entry, stop, target, invalid_at, invalid_tf, set_at, state, evaluated_until, last_close, triggered_at, resolved_at, r, mfe_r"
    )
    .in("state", ["waiting", "open"]);
  if (error) {
    console.error("plan_ideas:", error.message);
    return [];
  }
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const rows: IdeaRow[] = ((rowsRaw ?? []) as Record<string, unknown>[]).map((r) => ({
    ...(r as unknown as IdeaRow),
    entry: Number(r.entry),
    stop: Number(r.stop),
    target: Number(r.target),
    invalid_at: num(r.invalid_at),
    last_close: num(r.last_close),
    r: num(r.r),
    mfe_r: num(r.mfe_r),
  }));
  if (rows.length === 0) return [];

  // Eine Viertelstunde vor dem fruehesten Stand laden (Schluss davor fuer Spruenge).
  const fromMs = Math.min(...rows.map((r) => Date.parse(r.evaluated_until))) - 15 * MINUTE_MS;
  const candles = await loadIdeaCandles(supabase, "15m", fromMs, null, 1000);
  if (!candles) return [];

  const fmt = (n: number) => Math.round(n).toLocaleString("de-CH").replace(/[\u2019\u00a0]/g, "'");
  const time = (iso: string) =>
    new Intl.DateTimeFormat("de-CH", { timeZone: DISPLAY_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  const dayOf = (iso: string) => {
    const [, m, d] = iso.split("-");
    return `${d}.${m}.`;
  };
  const events: PushEvent[] = [];
  const writes: { patch: Record<string, unknown>; id: string; events: PushEvent[] }[] = [];

  for (const row of rows) {
    const levels: IdeaLevels = {
      dir: row.dir,
      entry: row.entry,
      stop: row.stop,
      target: row.target,
      invalidAt: row.invalid_at,
      invalidTf: row.invalid_tf,
    };
    const progress: IdeaProgress = {
      state: row.state,
      evaluatedUntil: Date.parse(row.evaluated_until),
      lastClose: row.last_close,
      triggeredAt: row.triggered_at,
      resolvedAt: row.resolved_at,
      r: row.r,
      mfeR: row.mfe_r,
    };
    let res = stepIdea(levels, progress, candles, nowMs);
    if (res.progress.state === "ambiguous" && res.progress.resolvedAt) {
      const at = Date.parse(res.progress.resolvedAt);
      const fine = await loadIdeaCandles(supabase, "1m", at, at + 15 * MINUTE_MS, 20);
      if (fine) res = stepIdeaRefined(levels, progress, candles, nowMs, fine);
    }
    const p = res.progress;
    const changed = p.state !== row.state;
    if (!changed && p.evaluatedUntil - progress.evaluatedUntil < IDEA_SAVE_EVERY_MS) continue;
    const rowEvents: PushEvent[] = [];
    for (const t of res.transitions) {
      const ev = ideaPushEvent(row, levels, t, { fmt, time, dayOf });
      if (ev && Date.parse(t.at) >= nowMs - PLAN_LATE_HOURS * 60 * MINUTE_MS) rowEvents.push(ev);
    }
    writes.push({
      id: row.id,
      events: rowEvents,
      patch: {
      state: p.state,
      evaluated_until: new Date(p.evaluatedUntil).toISOString(),
      last_close: p.lastClose,
      triggered_at: p.triggeredAt,
      resolved_at: p.resolvedAt,
      r: p.r,
      mfe_r: p.mfeR,
      updated_at: new Date(nowMs).toISOString(),
      },
    });
  }

  // Einzeln schreiben; nur wenn die Idee noch offen ist (nicht inzwischen
  // gestrichen oder geaendert), sonst auch kein Push. Erst schreiben, dann
  // pushen: so kommt kein Push doppelt.
  for (const w of writes) {
    const { data: done, error: e } = await supabase
      .from("plan_ideas")
      .update(w.patch as never)
      .eq("id", w.id)
      .in("state", ["waiting", "open"])
      .select("id");
    if (e) {
      console.error("plan_ideas schreiben:", e.message);
      continue;
    }
    if (done && done.length > 0) events.push(...w.events);
  }
  return events;
}

function ideaPushEvent(
  row: IdeaRow,
  levels: IdeaLevels,
  t: IdeaTransition,
  f: { fmt: (n: number) => string; time: (iso: string) => string; dayOf: (iso: string) => string }
): PushEvent | null {
  const richtung = row.dir === "long" ? "Long" : "Short";
  const crv = crvOf(levels);
  const idee = row.idea ? ` „${row.idea.length > 80 ? `${row.idea.slice(0, 79)}…` : row.idea}“` : "";
  const age = ageDays(row.set_at, Date.parse(t.at));
  const alter = age <= 0 ? "von heute" : age === 1 ? "1 Tag alt" : `${age} Tage alt`;
  const name = `Idee ${row.letter} vom ${f.dayOf(row.plan_date)}`;
  const levelsLine = `Einstieg ${f.fmt(row.entry)} · Stop ${f.fmt(row.stop)} · Ziel ${f.fmt(row.target)}${crv !== null ? ` · CRV ${crv.toFixed(1)}` : ""}`;
  const base = { link: "/lernen" };
  if (t.from === "waiting" && t.to === "open") {
    return {
      ...base,
      kind: "plan_idea",
      title: `Nexus Atlas — ${name} ausgelöst (${richtung})`,
      body: `Einstieg ${f.fmt(row.entry)} berührt (Kerze ${f.time(t.at)} Uhr, Idee ${alter}).${idee} Stop ${f.fmt(row.stop)}, Ziel ${f.fmt(row.target)}${crv !== null ? `, CRV ${crv.toFixed(1)}` : ""}. Bestätigung prüfen.`,
      explanation: PLAN_IDEA_EXPLANATION,
      details: [`${row.id}:open:${t.at}`, `${name}: ${richtung}`, levelsLine, `15m-Kerze ab ${f.time(t.at)} Uhr`],
    };
  }
  if (t.to === "missed") {
    return {
      ...base,
      kind: "plan_idea_end",
      title: `Nexus Atlas — ${name} verpasst (${richtung})`,
      body: `Ziel ${f.fmt(row.target)} erreicht, bevor der Einstieg ${f.fmt(row.entry)} kam (Kerze ${f.time(t.at)} Uhr).${idee} Die Idee ist beendet.`,
      explanation: PLAN_IDEA_END_EXPLANATION,
      details: [`${row.id}:missed:${t.at}`, `${name}: ${richtung}`, levelsLine, `Idee ${alter}`],
    };
  }
  if (t.to === "invalid" && levels.invalidAt !== null) {
    const marke = `${levels.invalidTf.toUpperCase()}-Schluss ${row.dir === "long" ? "unter" : "über"} ${f.fmt(levels.invalidAt)}`;
    return {
      ...base,
      kind: "plan_idea_end",
      title: `Nexus Atlas — ${name} ungültig (${richtung})`,
      body: `${marke} vor dem Einstieg (Kerze bis ${f.time(new Date(Date.parse(t.at) + 15 * MINUTE_MS).toISOString())} Uhr).${idee} Die Idee ist beendet.`,
      explanation: PLAN_IDEA_END_EXPLANATION,
      details: [`${row.id}:invalid:${t.at}`, `${name}: ${richtung}`, levelsLine, `Ungültig bei ${marke}`, `Idee ${alter}`],
    };
  }
  return null;
}

// Trend-Regel (Toby 11.12.2026): ersetzt "Zustandswechsel" und
// "Einstiegsfilter". Einmal pro Stunde (erster Lauf nach dem 1h-Schluss):
// Aendert sich die erlaubte Seite (Long / Short / kein Trade) nach Schluss >
// EMA50 > EMA200 auf 1h und 4h, ein Push. Dieselbe Regel wie die
// Leitaussage im Dashboard (_shared/trendRuleCore.ts). Dedupe ueber
// push_messages (kind "trend_rule", Schluessel in details[0]).
// Abfragen pro Stunde: 2, bei einem Wechsel 3.
const TREND_RULE_EXPLANATION =
  "Deine Trend-Regel: Long nur, wenn der 1h- und der 4h-Trend steigen, Short nur, wenn beide fallen, sonst kein Trade. " +
  "Trend heisst: Schluss über EMA50 über EMA200 (steigend) oder Schluss unter EMA50 unter EMA200 (fallend), sonst unklar. " +
  "Diese Meldung kommt nur, wenn sich die erlaubte Seite mit dem letzten 1h-Schluss geändert hat. " +
  "Sie ist kein Einstieg: Den liefert dein Setup an einer Zone. Keine Anlageberatung.";

const SIDE_DE: Record<string, string> = { long: "Long erlaubt", short: "Short erlaubt" };

async function trendRuleEvents(supabase: ReturnType<typeof createClient>, nowMs: number): Promise<PushEvent[]> {
  if (new Date(nowMs).getUTCMinutes() >= 15) return [];
  const load = (interval: "1h" | "4h", n: number) =>
    supabase
      .from("market_features")
      .select("candle_open_time, close_price, ema_50, ema_200")
      .eq("symbol", "BTCUSDT")
      .eq("interval", interval)
      .order("candle_open_time", { ascending: false })
      .limit(n);
  const [r1, r4] = await Promise.all([load("1h", 2), load("4h", 3)]);
  if (r1.error || r4.error) {
    console.error("market_features (Trend-Regel):", r1.error?.message ?? r4.error?.message);
    return [];
  }
  const change = trendRuleChange((r1.data ?? []) as FeatureEmaRow[], (r4.data ?? []) as FeatureEmaRow[]);
  // Nur die gerade geschlossene Kerze melden, nichts Altes nachliefern.
  if (!change || nowMs - Date.parse(change.closeIso) > 2 * 60 * MINUTE_MS) return [];

  const { data: sent } = await supabase
    .from("push_messages")
    .select("details")
    .eq("kind", "trend_rule")
    .gte("created_at", new Date(nowMs - 24 * 60 * MINUTE_MS).toISOString());
  const already = ((sent ?? []) as { details: unknown }[]).some(
    (r) => Array.isArray(r.details) && String(r.details[0]) === change.key
  );
  if (already) return [];

  const label = (s: "long" | "short" | null) => (s ? SIDE_DE[s] : "kein Trade");
  const time = new Intl.DateTimeFormat("de-CH", {
    timeZone: DISPLAY_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(change.closeIso));
  const title = change.after
    ? `Nexus Atlas — Trend-Regel: jetzt ${SIDE_DE[change.after]}`
    : "Nexus Atlas — Trend-Regel: jetzt kein Trade";
  return [
    {
      kind: "trend_rule",
      title,
      body: `1h ${change.trend1h}, 4h ${change.trend4h} (Kerze bis ${time} Uhr). Vorher: ${label(change.before)}.`,
      explanation: TREND_RULE_EXPLANATION,
      details: [
        change.key,
        `Vorher: ${label(change.before)}`,
        `Jetzt: ${label(change.after)}`,
        `1h ${change.trend1h} · 4h ${change.trend4h}`,
        `Kerze bis ${time} Uhr`,
      ],
      link: "/",
    },
  ];
}

// Ausgeblendete Zonen (Toby 04.12.2026): alte Zonen blendet Toby in
// AutarkTrade aus statt sie zu loeschen; der Sync legt sie in
// autark_hidden_zones ab. Einmal pro Stunde (erster Lauf nach dem 1h-Schluss,
// wie die Zonen-Ergebnisse): Reicht die letzte abgeschlossene 1h-Kerze bis auf
// HIDDEN_ZONE_PUSH_PCT an eine ausgeblendete Zone heran, ein Push. Dieselbe
// Zone hoechstens alle HIDDEN_ZONE_PUSH_REPEAT_DAYS Tage (Dedupe ueber
// push_messages, kind "hidden_zone", Schluessel in details[0]).
// Abfragen pro Stunde: 1 (keine ausgeblendeten Zonen) bis 3.
const HIDDEN_ZONE_EXPLANATION =
  "Du hast diese Zone in AutarkTrade ausgeblendet, weil sie damals weit weg war. Jetzt ist der Kurs wieder in der Nähe. " +
  "Nexus rechnet nicht mit ausgeblendeten Zonen (Regelcheck, Plan, Stops), erinnert aber an sie. " +
  "Wenn die Zone noch zählt: in AutarkTrade wieder einblenden, dann übernimmt Nexus sie als normale Zone mit ihrer Geschichte. " +
  "Das ist eine Erinnerung, keine Vorhersage.";

async function hiddenZoneEvents(supabase: ReturnType<typeof createClient>, nowMs: number): Promise<PushEvent[]> {
  if (new Date(nowMs).getUTCMinutes() >= 15) return [];
  const { data: rows, error } = await supabase.from("autark_hidden_zones").select("autark_id, price_low, price_high, label");
  if (error || !rows || rows.length === 0) {
    if (error) console.error("autark_hidden_zones:", error.message);
    return [];
  }
  const zones: HiddenZone[] = (rows as { autark_id: number; price_low: number; price_high: number; label: string | null }[]).map((r) => ({
    id: Number(r.autark_id),
    low: Number(r.price_low),
    high: Number(r.price_high),
    label: r.label,
  }));
  const { data: candles, error: candleError } = await supabase
    .from("candles")
    .select("open_time, high, low, close")
    .eq("exchange", "binance")
    .eq("symbol", "BTCUSDT")
    .eq("interval", "1h")
    .order("open_time", { ascending: false })
    .limit(2);
  if (candleError || !candles) {
    if (candleError) console.error("candles 1h:", candleError.message);
    return [];
  }
  const last = (candles as { open_time: string; high: number; low: number; close: number }[]).find(
    (c) => new Date(c.open_time).getTime() + 3_600_000 <= nowMs
  );
  if (!last) return [];
  const reached = hiddenZonesReached(zones, { high: Number(last.high), low: Number(last.low), close: Number(last.close) }, HIDDEN_ZONE_PUSH_PCT);
  if (reached.length === 0) return [];

  const { data: sentRows } = await supabase
    .from("push_messages")
    .select("details")
    .eq("kind", "hidden_zone")
    .gte("created_at", new Date(nowMs - HIDDEN_ZONE_PUSH_REPEAT_DAYS * 24 * 60 * MINUTE_MS).toISOString());
  const sentKeys = new Set(
    ((sentRows ?? []) as { details: unknown }[]).map((r) => (Array.isArray(r.details) ? String(r.details[0]) : ""))
  );
  return reached
    .filter((z) => !sentKeys.has(hiddenZonePushKey(z)))
    .slice(0, 2)
    .map((z) => {
      const t = hiddenZonePushText(z);
      return {
        kind: "hidden_zone",
        title: `Nexus Atlas — ${t.title}`,
        body: t.body,
        explanation: HIDDEN_ZONE_EXPLANATION,
        details: [hiddenZonePushKey(z), candleLabel("1h", last.open_time), `Schwelle: ${HIDDEN_ZONE_PUSH_PCT} % vor der Zone`],
      };
    });
}

Deno.serve(async (req: Request) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceRoleKey);

  const { data: vapidPrivateKey, error: keyError } = await supabase.rpc("get_secret", {
    secret_name: "VAPID_PRIVATE_KEY",
  });

  if (keyError || !vapidPrivateKey) {
    return new Response(
      JSON.stringify({ success: false, error: keyError ? keyError.message : "VAPID_PRIVATE_KEY nicht in Vault hinterlegt" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }

  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, vapidPrivateKey);

  let isTest = false;
  let customPayload: { title?: string; body?: string; url?: string; explanation?: string; kind?: string } | null = null;
  try {
    const body = await req.json();
    isTest = body?.test === true;
    if (body?.custom && typeof body.custom === "object") {
      customPayload = body.custom;
    }
  } catch {
    // Kein/leerer Body -- normaler Cron-Aufruf, kein Fehler.
  }

  const { data: subs, error: subsError } = await supabase
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth");

  if (subsError) {
    return new Response(JSON.stringify({ success: false, error: subsError.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (!subs || subs.length === 0) {
    return new Response(JSON.stringify({ success: true, skipped: "no_subscriptions" }), {
      headers: { "Content-Type": "application/json" },
    });
  }

  if (isTest) {
    const result = await sendEvent(supabase, subs as PushSubRow[], {
      kind: "test",
      title: "Nexus Atlas",
      body: "Test-Benachrichtigung — Push funktioniert.",
      explanation:
        "Diese Nachricht wurde über „Test-Benachrichtigung senden“ im Konto-Bereich ausgelöst. Sie bestätigt nur, dass Push-Nachrichten auf diesem Gerät ankommen und das Antippen hierher führt.",
    });
    return new Response(JSON.stringify({ success: true, test: true, ...result }), {
      headers: { "Content-Type": "application/json" },
    });
  }

  if (customPayload) {
    const title = typeof customPayload.title === "string" && customPayload.title.length > 0
      ? customPayload.title
      : "Nexus Atlas";
    const bodyText = typeof customPayload.body === "string" && customPayload.body.length > 0
      ? customPayload.body
      : "Neue Meldung.";
    const url = typeof customPayload.url === "string" && customPayload.url.length > 0
      ? customPayload.url
      : "/";
    const fallback = customExplanation(title);
    const result = await sendEvent(supabase, subs as PushSubRow[], {
      kind: typeof customPayload.kind === "string" && customPayload.kind.length > 0 ? customPayload.kind : fallback.kind,
      title,
      body: bodyText,
      explanation:
        typeof customPayload.explanation === "string" && customPayload.explanation.length > 0
          ? customPayload.explanation
          : fallback.explanation,
      link: url,
    });
    return new Response(JSON.stringify({ success: true, custom: true, ...result }), {
      headers: { "Content-Type": "application/json" },
    });
  }

  const events: PushEvent[] = [];
  const nowMs = Date.now();

  async function alreadySent(warningId: string, markId: string, eventDate: string): Promise<boolean> {
    const { data } = await supabase
      .from("news_warning_pushes_sent")
      .select("warning_id")
      .eq("warning_id", warningId)
      .eq("mark_id", markId)
      .eq("event_date", eventDate)
      .maybeSingle<NewsPushSentRow>();
    return !!data;
  }

  async function markSent(warningId: string, markId: string, eventDate: string): Promise<void> {
    await supabase.from("news_warning_pushes_sent").insert({ warning_id: warningId, mark_id: markId, event_date: eventDate });
  }

  let resultRouteCalled = false;
  async function readEconomicResult(eventKey: string, eventDate: string): Promise<EconomicResultRow | null> {
    const { data } = await supabase
      .from("economic_event_results")
      .select("bias, summary")
      .eq("event_key", eventKey)
      .eq("event_date", eventDate)
      .maybeSingle<EconomicResultRow>();
    return data ?? null;
  }

  // Liest die gespeicherte Einordnung; fehlt sie, einmal pro Lauf die
  // Next.js-Route anstossen (CRON_SECRET aus dem Vault, wie die Scheduler).
  async function fetchEconomicResult(eventKey: string, eventDate: string): Promise<EconomicResultRow | null> {
    const existing = await readEconomicResult(eventKey, eventDate);
    if (existing || resultRouteCalled) return existing;
    resultRouteCalled = true;
    const { data: cronSecret } = await supabase.rpc("get_secret", { secret_name: "CRON_SECRET" });
    if (!cronSecret) return null;
    try {
      await fetch(`${APP_URL}/api/economic-result/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cronSecret}` },
      });
    } catch (err) {
      console.error("economic-result/generate nicht erreichbar:", err instanceof Error ? err.message : String(err));
    }
    return await readEconomicResult(eventKey, eventDate);
  }

  // 4) Wirtschaftsdaten-Vorwarnung + Ergebnis -- laeuft UNABHAENGIG von
  // market_states, damit ein leerer market_states-Verlauf sie nicht blockiert.
  const allEventKeys = NEWS_MARKS.flatMap((m) => m.eventKeys);
  const { data: newsEvents } = await supabase
    .from("economic_calendar_events")
    .select("event_key, label, event_date, typical_time_et")
    .in("event_key", allEventKeys);

  for (const mark of NEWS_MARKS) {
    const matchingEvents = ((newsEvents ?? []) as EconomicEventRow[]).filter((e) =>
      mark.eventKeys.includes(e.event_key)
    );
    for (const ev of matchingEvents) {
      const markMs = zonedWallTimeToUtc(ev.event_date, mark.zeit, ZONE_US);
      // 14.10.2026 (Toby): Zeiten immer in Schweizer Zeit statt US-Ostkueste.
      const zeitLabel = `${new Intl.DateTimeFormat("de-CH", { timeZone: DISPLAY_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(markMs)} Uhr`;
      const what = NEWS_WHAT_DE[ev.event_key] ?? "";

      // Stufen 1+2: Vorwarnung mit allgemeiner Pfeil/Farb-Legende.
      for (const { stage, offsetMin, windowMin } of PRE_EVENT_STAGES) {
        const stageMarkId = `${mark.markId}_${stage}`;
        const targetMs = markMs - offsetMin * MINUTE_MS;
        if (nowMs < targetMs || nowMs >= targetMs + windowMin * MINUTE_MS) continue;
        if (await alreadySent(mark.warningId, stageMarkId, ev.event_date)) continue;

        const interpretation = NEWS_INTERPRETATION_DE[ev.event_key] ?? "";
        events.push({
          kind: "economic_pre",
          title: `Nexus Atlas — ${ev.label} in ${offsetMin} Min`,
          body: `${zeitLabel}. ${interpretation} ${legendeText(ev.event_key)}`.trim(),
          explanation:
            `${what} Veröffentlichung um ${zeitLabel} (Schweizer Zeit). Rund um solche Termine springt BTC oft in wenigen Minuten stark, ` +
            "Spreads werden breiter und Stopps werden häufiger ausgelöst, auch in beide Richtungen nacheinander. " +
            "Die Pfeile zeigen die übliche Lesart, nicht die sichere Reaktion. Die Nachricht ist eine Erinnerung, keine Prognose.",
          details: [`Termin: ${ev.label}, ${zeitLabel}`, interpretation, legendeText(ev.event_key)].filter(Boolean),
        });
        await markSent(mark.warningId, stageMarkId, ev.event_date);
      }

      // Stufe 3: Ergebnis aus economic_event_results.
      const resultMarkId = `${mark.markId}_result`;
      if (nowMs >= markMs && nowMs < markMs + RESULT_MAX_WAIT_MS) {
        if (!(await alreadySent(mark.warningId, resultMarkId, ev.event_date))) {
          const result = await fetchEconomicResult(ev.event_key, ev.event_date);
          if (result) {
            events.push({
              kind: "economic_result",
              title: `Nexus Atlas — ${ev.label}: ${BIAS_DE[result.bias] ?? result.bias} für BTC`,
              body: result.summary,
              explanation:
                `${what} Die Einordnung stammt aus den ersten Schlagzeilen nach der Veröffentlichung, von einer KI zusammengefasst. ` +
                "„Bullisch“ oder „bärisch“ beschreibt die übliche Lesart für BTC, nicht die tatsächliche Kursreaktion. " +
                "Die ersten Minuten danach sind oft unruhig, die eigentliche Richtung zeigt sich häufig erst später.",
              details: [`Einordnung: ${BIAS_DE[result.bias] ?? result.bias}`],
            });
            await markSent(mark.warningId, resultMarkId, ev.event_date);
          }
        }
      }
    }
  }

  const { data: states, error: statesError } = await supabase
    .from("market_states")
    .select("overall_state, confidence, score, timestamp_utc, mtf_alignment, risk_factors, patterns, factors")
    .order("timestamp_utc", { ascending: false })
    .limit(2);

  if (!statesError && states && states.length >= 2) {
    const [latest, previous] = states as unknown as MarketStateRow[];

    // 1) Zustandswechsel und 2) Einstiegsfilter-Uebergang: seit 11.12.2026
    // entfernt (Toby: "eine Leitaussage"). Beide hatten keinen messbaren
    // Nutzen (docs/research/PUSH-QUALITAET_2026-11-15.md, Auswertung vom
    // 11.12.2026). Ersatz: Trend-Regel-Push (trendRuleEvents).

    // 3a) Warnende Muster -- Crossing auf Pattern-NAME-Ebene.
    const prevPatternNames = new Set((previous.patterns ?? []).map((p) => p.name));
    // "Fragile Bullish" sendet seit 16.11.2026 keinen Push mehr (bleibt als
    // Muster in market_states/Lagebild): kein Vorhersagewert bei 1-4 h
    // (1898 Ereignisse seit 2022, Trefferquote ~Muenzwurf, siehe
    // docs/research/PUSH-QUALITAET_2026-11-15.md).
    const newPatterns = (latest.patterns ?? []).filter(
      (p) => !prevPatternNames.has(p.name) && !SILENT_PATTERNS.has(p.name)
    );
    for (const pattern of newPatterns) {
      events.push({
        kind: "pattern",
        title: `Nexus Atlas — Warnendes Muster: ${pattern.name}`,
        body: pattern.note,
        explanation:
          PATTERN_EXPLANATIONS_DE[pattern.name] ??
          "Ein Muster aus mehreren Faktoren der Marktlage, das auf eine mögliche Wende oder Schwäche hinweist. Interpretationshilfe, kein Handelssignal.",
        details: [pattern.note],
      });
    }

    // 3b) Uebrige Risiko-Faktoren -- nur was NEU dazu kam.
    const prevRiskSet = new Set(previous.risk_factors ?? []);
    const newRiskFactors = (latest.risk_factors ?? []).filter(
      (f) => f !== "warning_pattern" && !prevRiskSet.has(f)
    );
    for (const factor of newRiskFactors) {
      events.push({
        kind: `risk_${factor}`,
        title: "Nexus Atlas — Risiko-Warnung",
        body: RISK_FACTOR_LABELS_DE[factor] ?? factor,
        explanation:
          RISK_FACTOR_EXPLANATIONS_DE[factor] ??
          "Ein Risiko-Faktor der Marktlage ist neu aufgetreten. Er beschreibt, wie fragil die Lage ist, nicht in welche Richtung es geht.",
        details: await riskFactorDetails(supabase, factor, latest),
      });
    }
  }

  // 5) Regime-Wechsel je Zeitrahmen, Dedupe ueber regime_change_pushes_sent.
  for (const tf of REGIME_TIMEFRAMES) {
    const regimeRows = await fetchLatestRegimeRows(supabase, tf.interval);
    if (!regimeRows || regimeRows.length < 2) continue;
    const [latestRegime, previousRegime] = regimeRows;
    if (!latestRegime.regime || latestRegime.regime === previousRegime.regime) continue;

    const { data: sentRow } = await supabase
      .from("regime_change_pushes_sent")
      .select("interval")
      .eq("interval", tf.interval)
      .eq("candle_time", latestRegime.timestamp_utc)
      .maybeSingle();
    if (sentRow) continue;

    const fromLabel = REGIME_LABELS_DE[previousRegime.regime ?? ""] ?? previousRegime.regime;
    const toLabel = REGIME_LABELS_DE[latestRegime.regime] ?? latestRegime.regime;
    const note = REGIME_NOTE_DE[latestRegime.regime];
    const details = [`${fromLabel} → ${toLabel}`];
    if (latestRegime.adx_14 !== null && latestRegime.adx_14 !== undefined) {
      details.push(`ADX ${Number(latestRegime.adx_14).toFixed(1)}`);
    }
    details.push(candleLabel(tf.interval, latestRegime.timestamp_utc));
    const bodyText = details.join(" · ");
    events.push({
      kind: "regime",
      title: `Nexus Atlas — Regime (BTC · ${tf.label}): ${toLabel}`,
      body: note ? `${bodyText}. ${note}` : bodyText,
      explanation:
        `Die Marktphase (Regime) im ${tf.label}-Chart hat gewechselt. ${REGIME_EXPLANATION_DE[latestRegime.regime] ?? ""} ` +
        "Grundlage sind Trendstärke (ADX über 25 = bestätigter Trend), Richtung, Bollinger-Bänder und Volatilität. " +
        "Höhere Zeitrahmen (4h, 1D) sind träger, aber aussagekräftiger als 1h.",
      details: [
        `Zeitrahmen: ${tf.label}`,
        `Vorher: ${fromLabel}`,
        `Jetzt: ${toLabel}`,
        ...(latestRegime.adx_14 !== null && latestRegime.adx_14 !== undefined
          ? [`ADX: ${Number(latestRegime.adx_14).toFixed(1)}`]
          : []),
        candleLabel(tf.interval, latestRegime.timestamp_utc),
      ],
    });
    await supabase.from("regime_change_pushes_sent").upsert(
      { interval: tf.interval, candle_time: latestRegime.timestamp_utc, regime: latestRegime.regime },
      { onConflict: "interval,candle_time", ignoreDuplicates: true }
    );
  }

  // 6a) Zonen-Ergebnis (Zonen mit Gedaechtnis, Phase 4), siehe zoneAlarmEvents.
  try {
    events.push(...(await zoneAlarmEvents(supabase, nowMs)));
  } catch (err) {
    console.error("Zonen-Alarme:", err instanceof Error ? err.message : String(err));
  }

  // 6c) Tagesplan: Idee ausgeloest, verpasst oder ungueltig, siehe planIdeaEvents.
  try {
    events.push(...(await planIdeaEvents(supabase, nowMs)));
  } catch (err) {
    console.error("Tagesplan-Ideen:", err instanceof Error ? err.message : String(err));
  }

  // 6d) Trend-Regel: erlaubte Seite hat gewechselt, siehe trendRuleEvents.
  try {
    events.push(...(await trendRuleEvents(supabase, nowMs)));
  } catch (err) {
    console.error("Trend-Regel:", err instanceof Error ? err.message : String(err));
  }

  // 6b) Ausgeblendete Zonen in Reichweite, siehe hiddenZoneEvents.
  try {
    events.push(...(await hiddenZoneEvents(supabase, nowMs)));
  } catch (err) {
    console.error("Ausgeblendete Zonen:", err instanceof Error ? err.message : String(err));
  }

  // 6) Datenbank-Speicher (Toby 29.10.2026): Supabase Free-Plan erlaubt 500 MB,
  //    danach wird die DB schreibgeschuetzt. Ab 400 MB alle 3 Tage, ab 450 MB
  //    taeglich eine Warnung. Dedupe ueber push_messages.kind = "db_size".
  const { data: dbBytes, error: dbSizeError } = await supabase.rpc("get_db_size_bytes");
  const dbMb = Number(dbBytes) / 1024 / 1024;
  if (dbSizeError) console.error("get_db_size_bytes:", dbSizeError.message);
  if (!dbSizeError && Number.isFinite(dbMb) && dbMb >= DB_WARN_MB) {
    const critical = dbMb >= DB_CRITICAL_MB;
    const repeatMs = (critical ? 1 : 3) * 24 * 60 * MINUTE_MS;
    const { data: recentDbWarning } = await supabase
      .from("push_messages")
      .select("id")
      .eq("kind", "db_size")
      .gte("created_at", new Date(nowMs - repeatMs).toISOString())
      .limit(1);
    if (!recentDbWarning || recentDbWarning.length === 0) {
      events.push({
        kind: "db_size",
        title: `Nexus Atlas — Datenbank ${Math.round(dbMb)} von ${DB_LIMIT_MB} MB`,
        body: critical
          ? "Fast voll: Ab 500 MB speichert Nexus keine neuen Marktdaten mehr. Bitte jetzt aufräumen lassen."
          : "Der Speicher wird knapp. Bitte Claude bitten, Aufräum-Optionen vorzuschlagen.",
        explanation:
          "Nexus läuft im kostenlosen Plan von Supabase, der höchstens 500 MB erlaubt. Ist die Grenze erreicht, schaltet Supabase die Datenbank auf „nur lesen“: " +
          "Kurse, Orderflow und alle anderen Sammel-Daten werden dann nicht mehr gespeichert, das Dashboard friert ein. " +
          "Aufräumen heisst: Aufbewahrungsfristen kürzen oder grosse Tabellen prüfen; alternativ der Pro-Plan für 25 $ im Monat. Gelöscht wird nur mit deinem Okay.",
        details: [
          `Belegt: ${Math.round(dbMb)} MB von ${DB_LIMIT_MB} MB`,
          critical ? "Stufe: kritisch (ab 450 MB, Erinnerung täglich)" : "Stufe: Warnung (ab 400 MB, Erinnerung alle 3 Tage)",
        ],
        link: "/account",
      });
    }
  }

  if (events.length === 0) {
    return new Response(
      JSON.stringify({ success: true, skipped: "no_trigger" }),
      { headers: { "Content-Type": "application/json" } }
    );
  }

  let sent = 0;
  let removed = 0;
  let failed = 0;
  for (const ev of events) {
    const r = await sendEvent(supabase, subs as PushSubRow[], ev);
    sent += r.sent;
    removed += r.removed;
    failed += r.failed;
  }

  return new Response(
    JSON.stringify({ success: true, events: events.map((e) => e.title), sent, removed, failed }),
    { headers: { "Content-Type": "application/json" } }
  );
});
