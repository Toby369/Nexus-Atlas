// Gemeinsame Trend-Definition (Toby 11.12.2026: "eine Trend-Definition").
// Gilt fuer die Trend-Regel (lib/trendRule.ts), die MTF-Ampel
// (lib/mtfSignal.ts) und den Trend-Regel-Push (send-state-change-push):
// Schluss > EMA50 > EMA200 = steigend, Schluss < EMA50 < EMA200 = fallend,
// sonst unklar. Rein, ohne I/O, damit Deno und Vitest dieselbe Datei nutzen.

export type Trend = "steigend" | "fallend" | "unklar";
export type Side = "long" | "short";

export function trendFromEma(
  close: number | null | undefined,
  ema50: number | null | undefined,
  ema200: number | null | undefined
): Trend {
  if (close == null || ema50 == null || ema200 == null) return "unklar";
  if (!Number.isFinite(close) || !Number.isFinite(ema50) || !Number.isFinite(ema200)) return "unklar";
  if (close > ema50 && ema50 > ema200) return "steigend";
  if (close < ema50 && ema50 < ema200) return "fallend";
  return "unklar";
}

/** Welche Richtung die Regel gerade erlaubt (1h und 4h muessen passen). */
export function allowedSide(t1h: Trend, t4h: Trend): Side | null {
  if (t1h === "steigend" && t4h === "steigend") return "long";
  if (t1h === "fallend" && t4h === "fallend") return "short";
  return null;
}

/** Kurztext fuer Leitaussage und Push. */
export function allowedSideLabel(side: Side | null): string {
  if (side === "long") return "Long erlaubt";
  if (side === "short") return "Short erlaubt";
  return "Kein Trade";
}

export interface FeatureEmaRow {
  candle_open_time: string;
  close_price: number | string | null;
  ema_50: number | string | null;
  ema_200: number | string | null;
}

const HOUR_MS = 3_600_000;

function num(v: number | string | null): number | null {
  return v === null ? null : Number(v);
}

function trendOf(r: FeatureEmaRow): Trend {
  return trendFromEma(num(r.close_price), num(r.ema_50), num(r.ema_200));
}

/** 4h-Kerze, die zum Zeitpunkt atMs (Schluss der 1h-Kerze) schon geschlossen war. */
function closed4hAt(rows4h: FeatureEmaRow[], atMs: number): FeatureEmaRow | null {
  let best: FeatureEmaRow | null = null;
  for (const r of rows4h) {
    const close = Date.parse(r.candle_open_time) + 4 * HOUR_MS;
    if (close <= atMs && (!best || Date.parse(r.candle_open_time) > Date.parse(best.candle_open_time))) best = r;
  }
  return best;
}

export interface TrendRuleChange {
  key: string; // Dedupe-Schluessel: "trend_rule:<Schluss der 1h-Kerze>"
  closeIso: string; // Schluss der juengsten 1h-Kerze
  before: Side | null;
  after: Side | null;
  trend1h: Trend;
  trend4h: Trend;
}

/**
 * Hat sich die erlaubte Seite mit dem juengsten 1h-Schluss geaendert?
 * rows1h/rows4h: abgeschlossene Kerzen aus market_features (beliebig
 * sortiert, mindestens die zwei juengsten 1h- und 4h-Kerzen). Je Zeitpunkt
 * zaehlt die 4h-Kerze, die damals schon geschlossen war.
 */
export function trendRuleChange(rows1h: FeatureEmaRow[], rows4h: FeatureEmaRow[]): TrendRuleChange | null {
  const sorted = [...rows1h].sort((a, b) => Date.parse(b.candle_open_time) - Date.parse(a.candle_open_time));
  if (sorted.length < 2) return null;
  const [cur, prev] = sorted;
  const curClose = Date.parse(cur.candle_open_time) + HOUR_MS;
  const prevClose = Date.parse(prev.candle_open_time) + HOUR_MS;
  if (curClose - prevClose !== HOUR_MS) return null; // Luecke: lieber nichts melden
  const c4 = closed4hAt(rows4h, curClose);
  const p4 = closed4hAt(rows4h, prevClose);
  if (!c4 || !p4) return null;
  const t1 = trendOf(cur);
  const t4 = trendOf(c4);
  const after = allowedSide(t1, t4);
  const before = allowedSide(trendOf(prev), trendOf(p4));
  if (after === before) return null;
  const closeIso = new Date(curClose).toISOString();
  return { key: `trend_rule:${closeIso}`, closeIso, before, after, trend1h: t1, trend4h: t4 };
}
