"use client";

import { useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import type {
  EconomicCalendarEvent,
  EtfFlowDay,
  MarketRegime,
  MarketState,
  SystemBriefingConfig,
  SystemBriefingSnapshot,
} from "@/lib/types";
import type { TimeframeId } from "@/lib/timeframes";
import { deriveMarketContext } from "@/lib/marketContext";
import {
  isDirectionalLabelSuppressed,
  UNCLEAR_STATE_LABEL,
  buildCompactMarketStateSummary,
  computeConfidenceBreakdown,
} from "@/lib/marketStateSummary";
import {
  regimeLabel,
  regimeDescription,
  shouldSuppressRegimeDirectionalLabel,
} from "@/lib/marketRegime";
import { useLivePriceData } from "@/components/LivePriceDataProvider";
import { getSalomonInterpretation } from "@/lib/salomonInterpretation";
import { detectMomentumDivergence } from "@/lib/momentumDivergence";
import {
  regimeDirection,
  spotPressureDirection,
  summarizeConfirmation,
  regimeArrowDirection,
  spotPressureArrowDirection,
  marketContextArrowDirection,
  signArrowDirection,
  type ConfirmationSignal,
} from "@/lib/heroSummary";
import { useDashboardPoll } from "@/components/DashboardPollProvider";
import {
  RelativeTime,
  FullDateTime,
  hoursSince,
  RELATIVE_REFRESH_MS,
} from "@/components/ClientTimestamp";
import StatusLineSummary, { type StatusLineItem } from "@/components/StatusLineSummary";
import TradingHoursBadge from "@/components/TradingHoursBadge";
import EconomicHeroBadge from "@/components/EconomicHeroBadge";
import DivergenceHeroBadge from "@/components/DivergenceHeroBadge";
import { planSentence } from "@/lib/zones";
import HeadStatus from "@/components/HeadStatus";
import type { DecisionProps } from "@/components/TradeStepCards";
import BriefingScheduleSettings from "@/components/BriefingScheduleSettings";
import PanelInfo from "@/components/PanelInfo";
import SystemBriefingDetails, { isValidSystemBriefingResult } from "@/components/SystemBriefingDetails";
import { marketStateInfo, MARKET_STATE_FACTOR_INFO, momentumDivergenceInfo } from "@/lib/panelInfo";
import { fetchMtfDots, type MtfTimeframeDot } from "@/lib/mtfSignal";
import { computePriceChanges, fetchPriceReferences, type PriceReference } from "@/lib/priceChanges";
import { RISK_ELEVATING_PATTERN_NAMES } from "@/lib/patternDirection";
import MtfDotsRow from "@/components/MtfDotsRow";
import {
  FACTOR_GROUPS,
  FACTOR_LABELS,
  RISK_FACTOR_EXPLANATIONS,
  RISK_LABELS,
  factorColor,
  factorLabel,
  factorRawValueLabel,
  riskColor,
  riskFactorLabel,
} from "@/lib/marketStateFactors";
import { setVisibleInterval } from "@/lib/visibleInterval";
import { fetchRegimeMatrix } from "@/lib/regimeTimeframe";
import { TREND_RULE_START, type Side, type Trend } from "@/lib/trendRule";
import {
  LEAD_TONE_CLASS,
  candleStandText,
  kiDiffers,
  kiView,
  leadStatement,
  regimeStrength,
  stimmungText,
} from "@/lib/leitaussage";

const CUMULATIVE_ETF_DAYS = 5;

// Ab diesem Alter wird die KI-Einordnung nicht nur ausgeblendet, sondern
// automatisch EINMAL neu generiert (siehe Effect unten) -- bewusst enger als
// der allgemeine STALE_HOURS_THRESHOLD (12h, ClientTimestamp.tsx), der nur
// fuer reine Anzeige-Badges ohne eigene Aktion gilt. 8h: etwas mehr als
// die groesste Luecke im geplanten Zeitplan (system_briefing_config), damit
// der Nachlauf nur bei einem ausgefallenen geplanten Lauf einspringt statt
// zusaetzliche Gratis-Kontingente zu verbrauchen.
const NARRATIVE_AUTO_REFRESH_HOURS = 8;

function formatSignedPct(value: number | null) {
  if (value === null || Number.isNaN(value)) return "—";
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
}

// Die KI-Einordnung zeigt das FAZIT (kernaussage) des System-Briefing-
// Snapshots -- das ist bereits die kurze 1-2-saetzige Zusammenfassung
// (siehe lib/types.ts::SystemBriefingResult), keine clientseitige Kuerzung.
const SHORT_NARRATIVE_INFO_TEXT = [
  "Was das ist: das Fazit des System-Briefings -- eine KI-Synthese, die dein eigenes Regelwerk (Welz/Salomon-Methodik + \"Mein Trading System\"-Checkliste) und die berechnete Chart-Struktur auf den aktuellen Stand von Nexus' Faktoren anwendet (Bewegungsvorrat, 14-Faktoren-Engine, VWAP-Vector/CVD, Liquidations-Cluster, Marktkontext, ETF-Flows, Positionierung, News).",
  "Im Aufklapper darunter der ganze BTC-Marktbericht: Marktupdate, Momentum (RSI), Bitcoin Chart mit beiden Szenarien, Liquidationen, ETF-Flows, Wirtschaftskalender und dein Regelwerk-Check -- jedes Kursziel entspricht einem echten Key Level, nie einer frei geschätzten Zahl. Entscheidungsunterstützung, keine Anlageberatung.",
  "Andere Engine als die Leitaussage oben: die Leitaussage ist deine Trend-Regel (EMA 1H und 4H), dieser Kommentar wendet dein Regelwerk (Welz/Salomon/\"Mein Trading System\") auf alle Daten an. Sieht die KI es anders, steht darüber \"KI sieht es anders: …\" -- die Leitaussage bleibt die Trend-Regel.",
  `Automatische Aktualisierung: ist der zuletzt generierte Stand älter als ${NARRATIVE_AUTO_REFRESH_HOURS} Std., löst das Lagebild automatisch EINEN neuen System-Briefing-Aufruf aus -- bis dahin wird kein veralteter Text angezeigt. Normalerweise läuft das Briefing aber zu den Uhrzeiten unter "Zeitplan & Benachrichtigungen" (dort auch E-Mail/Push), "Neu generieren" stösst jederzeit manuell einen neuen Lauf an.`,
  "Seit dem letzten Lauf: vergleicht das Fazit mit dem vorherigen Briefing (Richtung, Überzeugungsgrad, Kernaussage) -- übernommen vom früheren Master-Report.",
  "Wichtig: Preis-/EMA-/sonstige Zahlen IM TEXT sind der Stand zum Generierungszeitpunkt (siehe Zeitstempel darunter), keine Live-Werte. Für den Live-Preis immer die BTC-Preis-Kachel nutzen.",
].join("\n\n");

function formatUsdM(value: number) {
  const abs = Math.abs(value);
  const sign = value >= 0 ? "+" : "-";
  return `${sign}$${abs.toFixed(1)}M`;
}

// Lagebild: fest platzierte Synthese ganz oben auf dem Dashboard. Ein Poll
// auf market_states liefert Zustand, Fazit-Satz und Detail; Setup-/Regime-
// Score, MTF-Ampel und Marktphase stehen als Kennzahlen daneben. Alles
// Weitere (Statuszeilen, 14 Faktoren, Muster, Risikofaktoren, vollstaendige
// Score-Karten) liegt im Aufklapper "Warum?".
//
// Die MTF-Ampel (5 Zeitrahmen, mit ADX-Nuance) ist die einzige Quelle fuer
// die Zeitrahmen-Lage -- die alte MTF-Alignment-% (nur 1H/4H/1D) konnte einen
// echten 15M-Gegentrend verdecken. Die KI-Einordnung stammt aus einer
// anderen Engine (dein Regelwerk) und wird bei Abweichung explizit gewarnt
// (briefingDivergence) statt stillschweigend widerspruechlich zu wirken.

const MARKET_STATE_REFRESH_MS = 60_000;
// Regime aendert sich hoechstens stuendlich (1H-Kerzen-Raster, siehe
// RegimeMatrixCard.tsx) -- gleicher Poll-Takt wie dort, damit Hero und
// Regime-Matrix-Kachel nie unterschiedliche Werte zeigen.
const REGIME_REFRESH_MS = 5 * 60_000;

// Marktphase der hoeheren Zeitrahmen (vorberechnet in market_state_latest,
// Cron alle 15 Min) -- gleicher Takt reicht.
const HIGHER_REGIME_REFRESH_MS = 15 * 60_000;
// Trend-Regel (lib/trendRule.ts) aendert sich hoechstens mit dem 1h-Schluss.
const TREND_RULE_REFRESH_MS = 5 * 60_000;

const TREND_TONE: Record<Trend, string> = { steigend: "text-up", fallend: "text-down", unklar: "text-text-faint" };
const STIMMUNG_TONE = { up: "text-up", down: "text-down", neutral: "text-text-muted" } as const;

const LEAD_INFO_TEXT = [
  "Die Leitaussage ist deine Trend-Regel (Test seit 07.12.2026): Long nur, wenn 1H und 4H steigen, Short nur, wenn beide fallen, sonst kein Trade.",
  "Trend je Zeitrahmen: Schluss über EMA50 über EMA200 = steigend, umgekehrt = fallend, sonst unklar. Die Punkte daneben (15M bis 1W) rechnen mit derselben Regel; voller Punkt = ADX ab 25, Ring = Trend noch schwach.",
  "Stärke: die Marktphase je Zeitrahmen, nur noch als Stärke ohne eigene Richtung.",
  "Stimmung: die 14-Faktoren-Engine. Sie hat seit August 2026 die schwächste Trefferquote und steht deshalb nur noch klein darunter (Details unter \"Warum?\").",
  "Stand: Schluss der letzten abgeschlossenen 1H-Kerze, auf der die Aussage beruht. Keine Anlageberatung.",
].join("\n\n");

interface TrendRuleNow {
  trend1h: Trend;
  trend4h: Trend;
  allowed: Side | null;
  candleClose?: string | null;
}


async function fetchLatestState(): Promise<{ data: MarketState | null; ok: boolean }> {
  const { data, error } = await supabase
    .from("market_states")
    .select("*")
    .order("timestamp_utc", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("Fehler beim Laden des Market State (Hero):", error.message);
    return { data: null, ok: false };
  }
  return { data, ok: true };
}

async function fetchLatestRegime(): Promise<MarketRegime | null> {
  const { data, error } = await supabase
    .from("market_state_matrix")
    .select("regime")
    .eq("symbol", "BTCUSDT")
    .eq("interval", "1h")
    .order("timestamp_utc", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("Fehler beim Laden des Regimes (Hero):", error.message);
    return null;
  }
  return data?.regime ?? null;
}

export default function HeroHeader({
  initialState,
  initialRegime,
  timeframe,
  recentEtfFlows,
  upcomingEconomicEvents,
  initialSystemBriefing,
  initialBriefingConfig,
  initialMtfDots,
  initialPriceReferences,
  keyLevels,
  variant = "lage",
  tradeStep,
}: {
  initialState: MarketState | null;
  initialRegime: MarketRegime | null;
  timeframe: TimeframeId;
  // Statisch pro Seitenaufruf (SSR-Prop aus app/page.tsx, dieselben
  // Rohdaten wie EtfFlowPanel) -- die Statuszeile aktualisiert dies bewusst
  // nicht per eigenem Live-Poll (ETF-Flows aendern sich langsamer als
  // Preis/OI/Regime), um keine zusaetzliche Polling-Schleife fuer die
  // Zusammenfassung einzufuehren. Die EtfFlowPanel-Kachel unten bleibt die
  // live aktualisierte Quelle.
  recentEtfFlows: EtfFlowDay[];
  // Statisch pro Seitenaufruf, dieselbe SSR-Quelle wie EconomicCalendarPanel
  // (getUpcomingEconomicEvents() in app/page.tsx) -- die Handelszeiten-Kachel
  // rechnet rein clientseitig gegen die Systemzeit weiter, braucht also
  // keinen eigenen Live-Poll dieser sich ohnehin selten aendernden Termine.
  upcomingEconomicEvents: EconomicCalendarEvent[];
  // Auszug des ohnehin vorhandenen System-Briefing-Snapshots fuer die
  // KI-Einordnung, kein eigener Fetch/Poll/Button hier.
  initialSystemBriefing: SystemBriefingSnapshot | null;
  // Zeitplan/E-Mail/Push des Briefings (system_briefing_config).
  initialBriefingConfig: SystemBriefingConfig | null;
  // MTF-Ampel (lib/mtfSignal.ts) -- 15M/1H/4H/1D/1W mit Trend-vs-
  // Trendbildung-Unterscheidung, unabhaengig vom mtf_alignment-Feld in state.
  initialMtfDots: MtfTimeframeDot[];
  // Kurs vor 1H/4H/1D/1W (lib/priceChanges.ts), die Veraenderung rechnet
  // gegen den Live-Preis.
  initialPriceReferences: PriceReference[];
  // Keylevels (Preis + Seite) aus getChartStructureData(), statisch pro
  // Seitenaufruf -- der TP-Standard-Vorschlag rechnet mit dem Live-Preis.
  keyLevels: { price: number }[];
  // 22.10.2026 (Toby): "lage" = Kachel 1 oben, "hintergrund" = Gesamteinschaetzung,
  // Scores, MTF und KI-Bericht als Kachel im Reiter Archiv. Beide Instanzen
  // pollen nur, was sie selbst zeigen.
  variant?: "lage" | "hintergrund";
  // Daten fuer Handlungszeile und Markt-Zeile (nur variant "lage").
  tradeStep?: DecisionProps;
}) {
  const isLage = variant === "lage";
  const [state, setState] = useState(initialState);
  const [lastSyncOk, setLastSyncOk] = useState(true);
  const [regime, setRegime] = useState(initialRegime);
  const [mtfDots, setMtfDots] = useState(initialMtfDots);
  const [priceReferences, setPriceReferences] = useState(initialPriceReferences);
  const [expandedRiskFactor, setExpandedRiskFactor] = useState<string | null>(null);
  const [regimeRows, setRegimeRows] = useState<{ label: string; regime: MarketRegime | null; adx: number | null }[]>([]);
  const [trendRule, setTrendRule] = useState<TrendRuleNow | null>(null);
  const { bundle, fetchedSinceIso, fetchedAtMs } = useDashboardPoll();
  const { latest: latestSnapshot } = useLivePriceData();

  useEffect(() => {
    const load = async () => {
      const { data, ok } = await fetchLatestState();
      setLastSyncOk(ok);
      if (ok && data) setState(data);
    };
    const stopPolling = setVisibleInterval(load, MARKET_STATE_REFRESH_MS);
    return () => stopPolling();
  }, []);

  // 1H-Regime auch fuer "Warum?" (Statuszeile Marktphase).
  useEffect(() => {
    if (isLage) return;
    const stopPolling = setVisibleInterval(async () => {
      const data = await fetchLatestRegime();
      setRegime(data);
    }, REGIME_REFRESH_MS);
    return () => stopPolling();
  }, [isLage]);

  useEffect(() => {
    if (isLage) return;
    const stopPolling = setVisibleInterval(async () => {
      setMtfDots(await fetchMtfDots());
    }, MARKET_STATE_REFRESH_MS);
    return () => stopPolling();
  }, [isLage]);

  // 07.12.2026 (Toby: Kachel wieder nach vorne, ausbauen): Marktphase fuer
  // 1H, 4H und 1D. Seit 11.12.2026 nur als Staerke mit ADX, ohne Richtung.
  useEffect(() => {
    if (isLage) return;
    const load = async () => {
      const [h1, h4, d1] = await Promise.all([
        fetchRegimeMatrix("1h"),
        fetchRegimeMatrix("4h"),
        fetchRegimeMatrix("1d"),
      ]);
      const row = (label: string, r: typeof h1) => ({
        label,
        regime: r.data?.regime ?? null,
        adx: r.data?.adx_14 != null ? Number(r.data.adx_14) : null,
      });
      setRegimeRows([row("1H", h1), row("4H", h4), row("1D", d1)]);
    };
    load();
    const stopPolling = setVisibleInterval(load, HIGHER_REGIME_REFRESH_MS);
    return () => stopPolling();
  }, [isLage]);

  // Trend-Regel (Toby 06.12.2026): welche Seite ist jetzt erlaubt? Gleiche
  // Quelle wie die Karte unter Lernen › Mein System.
  useEffect(() => {
    if (isLage) return;
    const load = async () => {
      try {
        const res = await fetch("/api/trend-rule", { cache: "no-store" });
        const json = await res.json();
        if (json.success && json.now) setTrendRule(json.now as TrendRuleNow);
      } catch {
        // Anzeige bleibt beim letzten Stand.
      }
    };
    load();
    const stopPolling = setVisibleInterval(load, TREND_RULE_REFRESH_MS);
    return () => stopPolling();
  }, [isLage]);

  useEffect(() => {
    if (!isLage) return;
    const stopPolling = setVisibleInterval(async () => {
      setPriceReferences(await fetchPriceReferences());
    }, MARKET_STATE_REFRESH_MS);
    return () => stopPolling();
  }, [isLage]);

  // Eine veraltete KI-Einordnung darf nie als aktueller Zustand lesbar sein
  // (Preise im Fliesstext stammen vom Generierungszeitpunkt). Ab
  // NARRATIVE_AUTO_REFRESH_HOURS wird automatisch EIN neuer Snapshot
  // angefordert (dieselbe Route wie "Neu generieren" unten, inkl. deren
  // Rate-Limit); narrativeAutoRefreshAttemptedRef begrenzt das
  // auf einen Versuch pro Mount. Start bei "unknown" (kein Text), damit vor
  // der ersten Date.now()-abhaengigen Berechnung nie ein potenziell
  // veralteter Text aufblitzt (Hydration, vgl. ClientTimestamp.tsx).
  const [narrativeSnapshot, setNarrativeSnapshot] = useState(initialSystemBriefing);
  const [narrativeFreshness, setNarrativeFreshness] = useState<"unknown" | "fresh" | "stale">("unknown");
  const [narrativeHoursOld, setNarrativeHoursOld] = useState<number | null>(null);
  const [narrativeRefreshing, setNarrativeRefreshing] = useState(false);
  const [narrativeRefreshError, setNarrativeRefreshError] = useState<string | null>(null);
  const narrativeAutoRefreshAttemptedRef = useRef(false);

  async function generateBriefing() {
    setNarrativeRefreshing(true);
    setNarrativeRefreshError(null);
    try {
      const res = await fetch("/api/system-briefing/generate", { method: "POST" });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error ?? `HTTP ${res.status}`);
      setNarrativeSnapshot(json.snapshot as SystemBriefingSnapshot);
    } catch (err) {
      setNarrativeRefreshError(err instanceof Error ? err.message : String(err));
    } finally {
      setNarrativeRefreshing(false);
    }
  }

  useEffect(() => {
    if (isLage || !narrativeSnapshot?.result?.fazit?.kernaussage) return;
    const update = async () => {
      const hours = hoursSince(narrativeSnapshot.generated_at, Date.now());
      setNarrativeHoursOld(hours);
      if (hours < NARRATIVE_AUTO_REFRESH_HOURS) {
        setNarrativeFreshness("fresh");
        return;
      }
      setNarrativeFreshness("stale");
      if (narrativeAutoRefreshAttemptedRef.current) return;
      narrativeAutoRefreshAttemptedRef.current = true;
      await generateBriefing();
    };
    update();
    const interval = setInterval(update, RELATIVE_REFRESH_MS);
    return () => clearInterval(interval);
  }, [narrativeSnapshot, isLage]);

  if (!state) {
    return (
      <section className="rounded-lg border border-accent/40 bg-surface-raised p-6">
        <p className="text-sm text-text-faint">Noch keine Market-State-Daten vorhanden.</p>
      </section>
    );
  }

  const suppressed = isDirectionalLabelSuppressed(state);

  // Marktkontext + Spot-Pressure aus demselben geteilten Poll-Bundle wie
  // MarketContextCard (dieselbe extrahierte Herleitung, kein separater
  // Fetch, kein neuer Rechenweg -- siehe lib/marketContext.ts::
  // deriveMarketContext).
  const marketContext = deriveMarketContext(bundle, timeframe, fetchedSinceIso, fetchedAtMs);
  const spotVerdict = marketContext.spotVerdict;

  const signals: ConfirmationSignal[] = [
    { name: "Marktphase", direction: regimeDirection(regime) },
    { name: "Spot Pressure", direction: spotPressureDirection(spotVerdict.verdict) },
  ];
  const confirmation = summarizeConfirmation(state.overall_state, state.confidence, signals);
  // Siehe StatusLineSummary.tsx: true/false markiert die beiden Zeilen, die
  // tatsaechlich Teil der Vergleichslogik oben sind (Marktphase, Spot
  // Pressure) -- die uebrigen Status-Zeilen bleiben unmarkiert (undefined),
  // da sie nie Teil von `signals` waren.
  function confirmsFor(signalName: string): boolean | undefined {
    if (!confirmation.primaryDirection) return undefined;
    if (confirmation.confirming.includes(signalName)) return true;
    if (confirmation.contradicting.includes(signalName)) return false;
    return undefined;
  }

  // Statuszeilen: eine Zeile je Sparte mit eigenem Wert + Pfeil (4-Zustands-
  // Logik siehe lib/heroSummary.ts). Nur Sparten mit einer echten,
  // dokumentierten Richtungsaussage -- Positionierung, Liquidationen und News
  // haben laut eigener Panel-Texte keine und stehen nur in ihren Kacheln.
  const regimeSuppressed = regime !== null && shouldSuppressRegimeDirectionalLabel(regime, state.confidence);
  const regimeLabelText = regime === null
    ? "—"
    : regimeSuppressed
      ? UNCLEAR_STATE_LABEL
      : regimeLabel(regime);

  const etfCumulative = recentEtfFlows.length > 0
    ? recentEtfFlows.slice(0, CUMULATIVE_ETF_DAYS).reduce((sum, f) => sum + (f.total_flow_usd_m ?? 0), 0)
    : null;
  const etfDays = Math.min(recentEtfFlows.length, CUMULATIVE_ETF_DAYS);

  const statusLines: StatusLineItem[] = [
    {
      key: "market-context",
      label: "Marktkontext",
      valueText: marketContext.result.label,
      arrow: marketContextArrowDirection(marketContext.result.scenario, marketContext.result.bias),
    },
    {
      key: "regime-matrix",
      label: "Marktphase",
      valueText: regimeLabelText,
      arrow: regimeArrowDirection(regime, regimeSuppressed),
      confirms: confirmsFor("Marktphase"),
    },
    {
      key: "spot-pressure",
      label: "Spot Pressure",
      valueText: spotVerdict.label,
      arrow: spotPressureArrowDirection(spotVerdict.verdict),
      confirms: confirmsFor("Spot Pressure"),
    },
    {
      key: "live-price",
      label: "Preis & Open Interest",
      valueText: `Preis ${formatSignedPct(marketContext.priceChangePct)} · OI ${formatSignedPct(marketContext.oiChangePct)}`,
      arrow: signArrowDirection(marketContext.priceChangePct),
    },
    {
      key: "etf-flow",
      label: "ETF-Flows & Makro",
      valueText:
        etfCumulative !== null
          ? `${formatUsdM(etfCumulative)} (${etfDays}T)`
          : "Keine Daten",
      arrow: signArrowDirection(etfCumulative),
    },
  ];

  const patterns = state.patterns ?? [];
  const mtf = state.mtf_alignment;
  const confidenceBreakdown = computeConfidenceBreakdown(state);
  const salomonInterpretation = getSalomonInterpretation(patterns, mtf);
  const momentumDivergence = detectMomentumDivergence(state);
  const fazit = narrativeSnapshot?.result?.fazit;
  const lead = leadStatement(trendRule?.allowed ?? null);
  const candleStand = candleStandText(trendRule?.candleClose);
  const stimmung = stimmungText(state.overall_state, suppressed, state.confidence);
  // Aeltere Snapshot-Formate (vor der Zusammenlegung mit Chart-Narrativ)
  // haben kein vollstaendiges Ergebnis -- dann nur das Fazit, keine Details.
  const briefingDetails =
    narrativeSnapshot?.result && isValidSystemBriefingResult(narrativeSnapshot.result)
      ? narrativeSnapshot.result
      : null;
  const livePrice = latestSnapshot?.last_price ?? null;
  const priceChanges = computePriceChanges(livePrice, priceReferences);
  const plan = planSentence(keyLevels, livePrice);

  if (isLage) return (
    <section className="rounded-lg border border-accent/40 bg-surface-raised p-5 sm:p-6 space-y-4">
      {/* Oben Aussage + vier Kennzahlen, alles Weitere im Aufklapper "Warum?"
          (siehe NEXUS-STRUKTUR-KONZEPT Abschnitt 8). */}
      {/* 22.10.2026 (Toby): Reihenfolge nach dem Trade-Ablauf -- oben nur Kurs,
          Plan-Satz und Warnungen; Gesamteinschaetzung, Scores, MTF und KI-Bericht
          stehen im Aufklapper "Details" (Vorschau: Artefakt "Nexus Dashboard neu"). */}
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5">
          <p className="text-[11px] uppercase tracking-[0.14em] text-text-faint">
            <span className="font-mono text-accent">1</span> · Lage BTC/USDT
          </p>
          <PanelInfo title="Gesamteinschätzung" content={marketStateInfo} />
        </span>
        <RelativeTime iso={state.timestamp_utc} className="text-[11px] text-text-faint" />
      </div>

      {/* 25.10.2026 (Toby): von den vier Zeitebenen bleiben 4H (Struktur) und
          1D (Trend, D13) -- 1H und 1W nutzt er kaum. */}
      {livePrice !== null && (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <p className="tabular font-mono text-3xl font-medium text-text">
            {livePrice.toLocaleString("de-CH", { maximumFractionDigits: 0 })}{" "}
            <span className="text-xs font-sans text-text-faint">USD · Bybit</span>
          </p>
          {priceChanges
            .filter(({ label }) => label === "4H" || label === "1D")
            .map(({ label, pct }) => (
              <span key={label} className="text-xs tabular font-mono">
                <span className="font-sans text-text-faint">{label} </span>
                <span className={pct >= 0 ? "text-up" : "text-down"}>
                  {pct >= 0 ? "+" : "−"}
                  {Math.abs(pct).toFixed(1)} %
                </span>
              </span>
            ))}
        </div>
      )}

      {tradeStep && (
        <HeadStatus tradeStep={tradeStep} plan={plan} />
      )}

      {!lastSyncOk && (
        <p className="text-xs text-down">
          Sync-Problem — zuletzt bekannte Gesamteinschätzung wird angezeigt.
        </p>
      )}

      <TradingHoursBadge events={upcomingEconomicEvents} />
      <EconomicHeroBadge events={upcomingEconomicEvents} />
      <DivergenceHeroBadge />
    </section>
  );

  return (
    <section className="rounded-lg border border-border bg-surface-raised p-5">
      {/* 07.12.2026 (Toby): wieder vorne im Reiter Lage, offen statt zugeklappt. */}
      <details className="group" open>
        <summary className="text-sm text-text-muted hover:text-text cursor-pointer select-none">
          Hintergrund: Trend-Regel, Stärke, KI-Kommentar
        </summary>
        <div className="pt-3 space-y-4">
      {/* 11.12.2026 (Toby: "möglichst klar und einheitlich"): EINE Leitaussage
          oben (Trend-Regel), alles andere als Begruendung darunter. */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="flex items-center gap-1.5">
            <p className="text-[11px] uppercase tracking-[0.14em] text-text-faint">
              Trend-Regel BTC · dein Test seit {TREND_RULE_START.split("-").reverse().join(".")}
            </p>
            <PanelInfo title="Leitaussage" content={LEAD_INFO_TEXT} />
          </span>
          {candleStand && <span className="text-[11px] text-text-faint">{candleStand}</span>}
        </div>
        {trendRule ? (
          <p className={`text-2xl sm:text-3xl font-bold leading-tight ${LEAD_TONE_CLASS[lead.tone]}`}>{lead.text}</p>
        ) : (
          <p className="text-2xl font-bold text-text-faint">Leitaussage lädt…</p>
        )}
        <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-xs text-text-muted">
          {trendRule && (
            <span>
              1H <span className={TREND_TONE[trendRule.trend1h]}>{trendRule.trend1h}</span> · 4H{" "}
              <span className={TREND_TONE[trendRule.trend4h]}>{trendRule.trend4h}</span>
            </span>
          )}
          <MtfDotsRow dots={mtfDots} />
        </div>
        <p className="text-xs text-text-faint leading-relaxed">
          Stärke:{" "}
          {regimeRows.length > 0
            ? regimeRows.map(({ label, regime: r, adx }, i) => (
                <span key={label} title={r ? regimeDescription(r) : undefined}>
                  {i > 0 && " · "}
                  <span className="text-text-muted">{label}</span> {regimeStrength(r, adx)}
                </span>
              ))
            : "—"}
        </p>
        <p className="text-xs text-text-faint">
          Stimmung (14 Faktoren): <span className={STIMMUNG_TONE[stimmung.tone]}>{stimmung.text}</span>
        </p>
      </div>

      {momentumDivergence.triggered && (
        <p className="flex items-center gap-1 text-xs text-warn">
          ⚠️ Momentum bestätigt den Trend nicht mehr (Prototyp-Hinweis)
          <PanelInfo title="Momentum-Divergenz-Hinweis" content={momentumDivergenceInfo} />
        </p>
      )}

      {/* KI-Kommentar: Fazit des System-Briefings. Kein eigenes Richtungs-
          Badge mehr; weicht die KI von der Leitaussage ab, steht es als Zeile da.
          Ab NARRATIVE_AUTO_REFRESH_HOURS wird automatisch EIN neuer Snapshot
          angefordert (siehe Effect oben). */}
      <div className="pt-3 border-t border-border/60 space-y-1.5">
        <div className="flex items-center gap-x-2.5 gap-y-1 flex-wrap text-xs">
          <span className="text-text-muted">KI-Kommentar</span>
          <PanelInfo title="KI-Kommentar" content={SHORT_NARRATIVE_INFO_TEXT} />
          {fazit && narrativeFreshness === "fresh" && narrativeSnapshot && (
            <FullDateTime iso={narrativeSnapshot.generated_at} className="text-text-faint" />
          )}
          <button
            type="button"
            onClick={generateBriefing}
            disabled={narrativeRefreshing}
            className="ml-auto px-2.5 py-1 text-[11px] rounded-md border border-border text-text-muted hover:text-text disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {narrativeRefreshing ? "Generiert…" : "Neu generieren"}
          </button>
        </div>
        {fazit && trendRule && narrativeFreshness === "fresh" && kiDiffers(fazit.bias, trendRule.allowed) && (
          <p className="text-xs text-warn">
            KI sieht es anders: {kiView(fazit.bias)} (Überzeugung {fazit.confidence}/100). Die Leitaussage oben
            bleibt die Trend-Regel.
          </p>
        )}
        {!fazit?.kernaussage ? (
          narrativeRefreshError ? (
            <p className="text-xs text-down">Generierung fehlgeschlagen: {narrativeRefreshError}</p>
          ) : (
            <p className="text-xs text-text-faint">
              {narrativeRefreshing ? "Einordnung wird generiert…" : "Noch keine Einordnung generiert."}
            </p>
          )
        ) : narrativeFreshness === "stale" ? (
          narrativeRefreshError ? (
            <p className="text-xs text-down">
              Einordnung ist veraltet (Stand vor {narrativeHoursOld} Std.), Aktualisierung fehlgeschlagen (
              {narrativeRefreshError}).
            </p>
          ) : (
            <p className="text-xs text-text-faint">
              Einordnung ist veraltet (Stand vor {narrativeHoursOld} Std.) —{" "}
              {narrativeRefreshing ? "wird automatisch aktualisiert…" : "Aktualisierung wird angefordert…"}
            </p>
          )
        ) : narrativeFreshness === "fresh" ? (
          <>
            {narrativeRefreshError && (
              <p className="text-xs text-down">Neu generieren fehlgeschlagen: {narrativeRefreshError}</p>
            )}
            {narrativeSnapshot?.result?.schlagzeile && (
              <p className="text-base font-semibold text-text leading-snug">{narrativeSnapshot.result.schlagzeile}</p>
            )}
            <p className="text-sm text-text-muted leading-relaxed">{fazit.kernaussage}</p>
            {narrativeSnapshot?.result?.aenderungSeitLetztem && (
              <p className="text-xs text-text-faint italic leading-relaxed">
                Seit dem letzten Lauf: {narrativeSnapshot.result.aenderungSeitLetztem}
              </p>
            )}
          </>
        ) : null}

        {briefingDetails && narrativeFreshness === "fresh" && (
          <details className="pt-1">
            <summary className="text-xs text-text-muted hover:text-text cursor-pointer select-none">
              Ganzer Marktbericht (Chart, Szenarien, Liquidationen, ETF, Kalender, Regelwerk)
            </summary>
            <div className="pt-2">
              <SystemBriefingDetails result={briefingDetails} />
            </div>
          </details>
        )}

        <details className="pt-1">
          <summary className="text-xs text-text-muted hover:text-text cursor-pointer select-none">
            Zeitplan &amp; Benachrichtigungen
          </summary>
          <div className="pt-2">
            <BriefingScheduleSettings initialConfig={initialBriefingConfig} />
          </div>
        </details>
      </div>

      <details className="pt-3 border-t border-border/60">
        <summary className="text-xs text-text-muted hover:text-text cursor-pointer select-none">
          Warum? Faktoren und Signale im Detail
        </summary>

        <div className="pt-3 space-y-4">
          <StatusLineSummary
            items={statusLines}
            heading={
              confirmation.primaryDirection && confirmation.totalComparable > 0
                ? `${confirmation.confirmingCount} von ${confirmation.totalComparable} unabhängigen Signalen bestätigen (✓/✗ unten)`
                : undefined
            }
          />

          <div className="space-y-3">
            <span className="flex items-center gap-1.5 flex-wrap">
              <h3 className="text-xs uppercase tracking-[0.15em] text-text-muted">
                Stimmung (14 Faktoren) im Detail
              </h3>
              <span className="text-[10px] text-text-faint border border-border rounded px-1">
                wird neu validiert
              </span>
            </span>
            <p className="text-sm text-text-muted leading-relaxed">{buildCompactMarketStateSummary(state)}</p>

            <div className="flex gap-x-4 gap-y-1 flex-wrap items-baseline text-xs text-text-faint">
              <span>Verlässlichkeit: {Math.round(state.confidence)}/100</span>
              <span>Datenabdeckung: {Math.round(state.data_coverage_pct)}%</span>
              <span>Signal-Stärke: {Math.round(confidenceBreakdown.signalStrengthPct)}%</span>
              <span>
                Konsens:{" "}
                {confidenceBreakdown.consensusPct !== null
                  ? `${Math.round(confidenceBreakdown.consensusPct)}%`
                  : "—"}
              </span>
              {state.risk_level && (
                <span>
                  Risk:{" "}
                  <span className={riskColor(state.risk_level)}>
                    {RISK_LABELS[state.risk_level] ?? state.risk_level}
                  </span>
                </span>
              )}
            </div>

            {patterns.filter((p) => !RISK_ELEVATING_PATTERN_NAMES.has(p.name)).length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {patterns
                  .filter((p) => !RISK_ELEVATING_PATTERN_NAMES.has(p.name))
                  .map((p) => (
                    <span
                      key={p.name}
                      className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border border-accent/30 text-text-muted"
                    >
                      {p.name}
                      <PanelInfo title={p.name} content={p.note} />
                    </span>
                  ))}
              </div>
            )}

            {salomonInterpretation && (
              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border border-border text-text-faint w-fit">
                Salomon: {salomonInterpretation.phase}
                <PanelInfo title={`Salomon: ${salomonInterpretation.phase}`} content={salomonInterpretation.sentence} />
              </span>
            )}

            {state.risk_factors && state.risk_factors.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap gap-1.5">
                  {state.risk_factors.map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setExpandedRiskFactor((current) => (current === f ? null : f))}
                      aria-expanded={expandedRiskFactor === f}
                      className={`text-[11px] px-2 py-0.5 rounded-full border transition-colors ${
                        expandedRiskFactor === f
                          ? "border-down/60 bg-down/10 text-down"
                          : "border-down/30 text-down/90 hover:border-down/50"
                      }`}
                    >
                      {riskFactorLabel(f, patterns)}
                    </button>
                  ))}
                </div>
                {expandedRiskFactor && state.risk_factors.includes(expandedRiskFactor) && (
                  <p className="text-xs text-text-muted leading-relaxed pl-0.5">
                    {RISK_FACTOR_EXPLANATIONS[expandedRiskFactor] ?? "Keine Erklärung verfügbar."}
                  </p>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1.5">
              {FACTOR_GROUPS.map((group) => {
                const rows = group.keys
                  .map((key) => ({ key, factor: state.factors?.[key] }))
                  .filter((r): r is { key: string; factor: MarketState["factors"][string] } => !!r.factor);
                if (rows.length === 0) return null;
                return (
                  <div key={group.title} className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1.5">
                    <div className="sm:col-span-2 text-text-faint uppercase tracking-[0.1em] text-[10px] mt-1">
                      {group.title}
                    </div>
                    {rows.map(({ key, factor }) => {
                      const rawValue = factorRawValueLabel(key, factor.basis);
                      return (
                        <div key={key} className="text-xs">
                          <span className="text-text-muted">{FACTOR_LABELS[key] ?? key}: </span>
                          <span className={factorColor(factor.value)}>{factorLabel(factor.value)}</span>
                          {rawValue && <span className="text-text-faint"> ({rawValue})</span>}
                          {MARKET_STATE_FACTOR_INFO[key] && (
                            <PanelInfo title={FACTOR_LABELS[key] ?? key} content={MARKET_STATE_FACTOR_INFO[key]} className="ml-1" />
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>

            <p className="text-xs text-text-faint">
              Kombiniert 14 unabhängige Datenquellen zu einem Gesamtzustand — Rohmaterial für eine
              Einordnung, kein Handelssignal.
            </p>
          </div>

        </div>
      </details>
        </div>
      </details>
    </section>
  );
}
