// Trend-Regel (Toby 06.12.2026, aus der Journal-Auswertung vom 28.11.2026):
// 289 BTC-Trades, gegen den Trend -2.26 $ je Trade, mit dem Trend -1.13 $.
// Die Regel wird jetzt mit den naechsten 30-50 Trades echt getestet:
//   1. Einstieg nur, wenn der 1h- und der 4h-Trend zur Richtung passen.
//   2. Immer einen Stop setzen.
//   3. Kein vorzeitiger Ausstieg, nur Stop oder Ziel.
//
// Trend wie in der Auswertung: letzte abgeschlossene Kerze vor dem Zeitpunkt,
// Schluss > EMA50 > EMA200 = steigend, Schluss < EMA50 < EMA200 = fallend,
// sonst "unklar". Punkt 3 kann Nexus nicht pruefen (das Ziel steht nicht im
// Journal) -- er bleibt Selbstkontrolle.

import type { Candle } from "@/lib/candles";

/** Erster Tag des Tests (Schweizer Zeit). Trades davor zaehlen nicht. */
export const TREND_RULE_START = "2026-12-07";
/** Geplanter Umfang des Tests. */
export const TREND_RULE_TARGET = { min: 30, max: 50 };

export const TREND_RULE_CHECKLIST = [
  "1h- und 4h-Trend zeigen in meine Richtung",
  "Stop ist gesetzt (auch in AutarkTrade eingetragen)",
  "Ziel steht fest; ich steige nur bei Stop oder Ziel aus",
];

export type Trend = "steigend" | "fallend" | "unklar";
export type Side = "long" | "short";

const EMA_FAST = 50;
const EMA_SLOW = 200;
/** Kerzen vor dem Zeitpunkt, damit die EMA200 eingeschwungen ist. */
export const TREND_WARMUP_CANDLES = 600;

function ema(values: number[], n: number): number {
  const k = 2 / (n + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

/**
 * Trend der letzten abgeschlossenen Kerze vor atMs. candles aufsteigend
 * sortiert; stepMs ist die Kerzenlaenge.
 */
export function trendAt(candles: Candle[], atMs: number, stepMs: number): Trend {
  let end = candles.length;
  while (end > 0 && Date.parse(candles[end - 1].openTime) + stepMs > atMs) end--;
  if (end < EMA_SLOW) return "unklar";
  const closes = candles.slice(Math.max(0, end - TREND_WARMUP_CANDLES), end).map((c) => c.close);
  const close = closes[closes.length - 1];
  const fast = ema(closes, EMA_FAST);
  const slow = ema(closes, EMA_SLOW);
  if (close > fast && fast > slow) return "steigend";
  if (close < fast && fast < slow) return "fallend";
  return "unklar";
}

/** Welche Richtung die Regel gerade erlaubt. */
export function allowedSide(t1h: Trend, t4h: Trend): Side | null {
  if (t1h === "steigend" && t4h === "steigend") return "long";
  if (t1h === "fallend" && t4h === "fallend") return "short";
  return null;
}

export interface RuleTradeInput {
  trade_id: string;
  side: string;
  entry_time: string;
  exit_time: string | null;
  stop_loss: number | string | null;
  net_pnl: number | string | null;
}

export interface RuleTrade {
  id: string;
  side: Side;
  entryTime: string;
  minutes: number | null;
  trend1h: Trend;
  trend4h: Trend;
  withTrend: boolean;
  hasStop: boolean;
  /** Punkte 1 und 2 erfuellt (Punkt 3 prueft Nexus nicht). */
  ruleOk: boolean;
  netPnl: number | null;
}

const toNum = (v: number | string | null): number | null => {
  if (v === null || v === "") return null;
  const n = typeof v === "number" ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

export function evaluateRuleTrade(t: RuleTradeInput, trend1h: Trend, trend4h: Trend): RuleTrade | null {
  const side = t.side === "long" || t.side === "short" ? t.side : null;
  if (!side) return null;
  const withTrend = allowedSide(trend1h, trend4h) === side;
  const stop = toNum(t.stop_loss);
  const hasStop = stop !== null && stop > 0;
  const entryMs = Date.parse(t.entry_time);
  const exitMs = t.exit_time ? Date.parse(t.exit_time) : NaN;
  return {
    id: t.trade_id,
    side,
    entryTime: t.entry_time,
    minutes: Number.isFinite(exitMs) ? Math.round((exitMs - entryMs) / 60_000) : null,
    trend1h,
    trend4h,
    withTrend,
    hasStop,
    ruleOk: withTrend && hasStop,
    netPnl: toNum(t.net_pnl),
  };
}

export interface RuleGroup {
  count: number;
  pnl: number;
  wins: number;
}

export interface RuleSummary {
  total: number;
  ruleOk: RuleGroup;
  other: RuleGroup;
}

function group(trades: RuleTrade[]): RuleGroup {
  return {
    count: trades.length,
    pnl: Math.round(trades.reduce((s, t) => s + (t.netPnl ?? 0), 0) * 100) / 100,
    wins: trades.filter((t) => (t.netPnl ?? 0) > 0).length,
  };
}

export function summarizeRule(trades: RuleTrade[]): RuleSummary {
  return {
    total: trades.length,
    ruleOk: group(trades.filter((t) => t.ruleOk)),
    other: group(trades.filter((t) => !t.ruleOk)),
  };
}
