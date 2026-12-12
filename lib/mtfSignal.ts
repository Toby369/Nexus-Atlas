import { supabase } from "./supabase";
import type { MarketFeaturesMtfRow } from "./types";
import { trendFromEma } from "../supabase/functions/_shared/trendRuleCore";

// MTF-Ampel (Multi-Timeframe-Signalzeile, 15M/1H/4H/1D/1W) -- fasst je
// Zeitrahmen die Richtung nach der Trend-Regel (Schluss vs. EMA50 vs.
// EMA200, seit 11.12.2026 statt Swing-Struktur, damit Ampel und
// Leitaussage nie gegeneinander zeigen; die Swing-Struktur bleibt fuer die
// Zonen und compute-market-state) +
// ADX-Schwelle (dieselbe 25er-Wilder-Schwelle wie TREND_EXPANSION_* vs.
// TREND_FORMING_* in classify_market_regime(), siehe Migration
// close_regime_adx_dead_zone_trend_forming) zu einem 6-stufigen Ampel-
// Status zusammen. Bewusst KEINE neue Berechnung/kein neuer Cron -- reine
// Anzeige bereits vorhandener market_features-Spalten.
//
// 1W kommt wie alle anderen Intervalle aus collect-candles (Binance Futures
// Klines, Backfill bis 2019) -- kein Sonderfall.

export type MtfDotStatus =
  | "bullish_confirmed"
  | "bullish_forming"
  | "bearish_confirmed"
  | "bearish_forming"
  | "neutral"
  | "no_data";

export interface MtfTimeframeDot {
  timeframe: string; // Anzeige-Label, z.B. "15M"
  status: MtfDotStatus;
  detail: string; // Tooltip-Text (native title-Attribut, siehe RegimeMatrixCard)
}

// Zeitrahmen, fuer die market_features tatsaechlich gepflegt wird (collect-
// candles) -- Reihenfolge = Anzeige-Reihenfolge von kurz nach lang.
export const MTF_TIMEFRAMES: { interval: string; label: string }[] = [
  { interval: "15m", label: "15M" },
  { interval: "1h", label: "1H" },
  { interval: "4h", label: "4H" },
  { interval: "1d", label: "1D" },
  { interval: "1w", label: "1W" },
];

// Dieselbe Wilder-Schwelle wie TREND_EXPANSION_* in classify_market_regime()
// (research-python/src/regime.py::RegimeThresholds.adx_trend_threshold) --
// ADX >= 25 gilt als bestaetigter Trend, darunter (bei sonst uebereinstimmender
// Struktur) als "Trendbildung" statt vollem Trend.
const ADX_TREND_THRESHOLD = 25;

/** Spalten fuer die Ampel (Client- und Server-Query). */
export const MTF_SELECT = "interval, candle_open_time, close_price, ema_50, ema_200, adx_14";

const INTERVAL_MS: Record<string, number> = {
  "15m": 15 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "4h": 4 * 60 * 60 * 1000,
  "1d": 24 * 60 * 60 * 1000,
  "1w": 7 * 24 * 60 * 60 * 1000,
};

// Wie lange eine Kerze nach ihrem Schluss noch als "aktuell" gilt -- 2x
// Intervalllaenge (Puffer fuer einen verspaeteten Cron-Lauf), mindestens
// 30 Minuten. Gleiches Prinzip wie isFreshCandle() in der compute-market-
// state Edge Function, hier lokal nachgebildet (Frontend hat keinen Zugriff
// auf die Function).
function maxAgeMsFor(interval: string): number {
  const intervalMs = INTERVAL_MS[interval] ?? 60 * 60 * 1000;
  return Math.max(intervalMs * 2, 30 * 60 * 1000);
}

function isFreshCandle(candleOpenTimeIso: string, interval: string): boolean {
  const closeTimeMs = new Date(candleOpenTimeIso).getTime() + (INTERVAL_MS[interval] ?? 0);
  const ageMs = Date.now() - closeTimeMs;
  return ageMs >= 0 && ageMs <= maxAgeMsFor(interval);
}

function fmtAdx(adx: number | null): string {
  return adx !== null ? adx.toFixed(0) : "—";
}

export function classifyMtfDot(timeframeLabel: string, row: MarketFeaturesMtfRow | null): MtfTimeframeDot {
  if (!row || !isFreshCandle(row.candle_open_time, row.interval)) {
    return { timeframe: timeframeLabel, status: "no_data", detail: `${timeframeLabel}: keine aktuellen Daten` };
  }

  const n = (v: number | string | null) => (v === null ? null : Number(v));
  const adx_14 = n(row.adx_14);
  const trend = trendFromEma(n(row.close_price), n(row.ema_50), n(row.ema_200));
  const strong = adx_14 !== null && adx_14 >= ADX_TREND_THRESHOLD;
  const adxText = strong ? `ADX ${fmtAdx(adx_14)}` : `ADX ${fmtAdx(adx_14)} < 25, Trend noch schwach`;
  if (trend === "steigend") {
    return {
      timeframe: timeframeLabel,
      status: strong ? "bullish_confirmed" : "bullish_forming",
      detail: `${timeframeLabel}: steigend (${adxText})`,
    };
  }
  if (trend === "fallend") {
    return {
      timeframe: timeframeLabel,
      status: strong ? "bearish_confirmed" : "bearish_forming",
      detail: `${timeframeLabel}: fallend (${adxText})`,
    };
  }
  return { timeframe: timeframeLabel, status: "neutral", detail: `${timeframeLabel}: unklar (Kurs zwischen den EMAs)` };
}

// Reine Zusammenfuehrung (keine I/O) -- rowsByInterval kommt aus einem
// server- oder client-seitigen Supabase-Read, siehe getLatestMtfDots()
// (app/page.tsx) bzw. fetchMtfDots() (components/RegimeMatrixCard.tsx).
export function buildMtfDots(rowsByInterval: Record<string, MarketFeaturesMtfRow | null>): MtfTimeframeDot[] {
  return MTF_TIMEFRAMES.map((tf) => classifyMtfDot(tf.label, rowsByInterval[tf.interval] ?? null));
}

export const MTF_DOT_COLOR_CLASSES: Record<MtfDotStatus, string> = {
  bullish_confirmed: "bg-up",
  // Trendbildung als hohler Ring in der Richtungsfarbe -- ein gemeinsames
  // Gold fuer beide Richtungen liess die Richtung nicht erkennen, obwohl
  // sie in die Bullisch/Bärisch-Zaehlung einfliesst.
  bullish_forming: "border-2 border-up",
  bearish_confirmed: "bg-down",
  bearish_forming: "border-2 border-down",
  neutral: "bg-text-faint",
  no_data: "bg-surface-raised border border-border",
};

// Client-seitiger Fetch, gemeinsam genutzt von jeder Kachel mit eigenem
// Live-Poll (RegimeMatrixCard, HeroHeader, TradeDebateCard) -- eine Query je Zeitrahmen,
// analoges Muster wie mtf_alignment in der compute-market-state Edge
// Function. An EINER Stelle statt pro Kachel dupliziert, weil ab drei
// Konsumenten derselben Query die Kopie mehr Pflegeaufwand als Nutzen
// gebracht haette (anders als sonst im Projekt ueblich, wo jede Kachel
// ihren eigenen kleinen Fetch haelt).
export async function fetchMtfDots(): Promise<MtfTimeframeDot[]> {
  const rows = await Promise.all(
    MTF_TIMEFRAMES.map(async ({ interval }) => {
      const { data, error } = await supabase
        .from("market_features")
        .select(MTF_SELECT)
        .eq("symbol", "BTCUSDT")
        .eq("interval", interval)
        .order("candle_open_time", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) {
        console.error(`Fehler beim Laden der MTF-Ampel (${interval}):`, error.message);
        return [interval, null] as const;
      }
      return [interval, data] as const;
    })
  );
  return buildMtfDots(Object.fromEntries(rows));
}
