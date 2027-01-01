// Anzeige-Schicht fuer die 15m-Footprint-Zusammenfassung (Tabelle footprint_15m,
// befuellt von der Edge Function collect-footprint). Rein beschreibend: zeigt, wo
// der POC lag und wo gestapelte Imbalances standen, kein Handelssignal.

export interface FootprintStackView {
  rows: number;
  low: number;
  high: number;
}

export interface FootprintQuarterView {
  openTime: string;
  volume: number | null;
  delta: number | null;
  deltaPct: number | null;
  open: number | null;
  close: number | null;
  pocPrice: number | null;
  pocBid: number | null;
  pocAsk: number | null;
  pocZone: "upper_wick" | "lower_wick" | "body" | null;
  buyImbalances: number;
  sellImbalances: number;
  buyStack: FootprintStackView | null;
  sellStack: FootprintStackView | null;
  divergence: "bullish" | "bearish" | null;
  /** Nachrichtenspitze mit zu vielen Trades: nicht ausgewertet. */
  truncated: boolean;
}

export const FOOTPRINT_SELECT =
  "open_time, volume, delta, delta_pct, open_price, close_price, poc_price, poc_bid, poc_ask, poc_zone, " +
  "buy_imbalances, sell_imbalances, buy_stack_rows, buy_stack_low, buy_stack_high, " +
  "sell_stack_rows, sell_stack_low, sell_stack_high, divergence, truncated";

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function stack(rows: unknown, low: unknown, high: unknown): FootprintStackView | null {
  const r = num(rows);
  const l = num(low);
  const h = num(high);
  return r !== null && l !== null && h !== null ? { rows: r, low: l, high: h } : null;
}

export function mapFootprintRow(r: Record<string, unknown>): FootprintQuarterView | null {
  if (typeof r.open_time !== "string" || !Number.isFinite(Date.parse(r.open_time))) return null;
  const zone = r.poc_zone === "upper_wick" || r.poc_zone === "lower_wick" || r.poc_zone === "body" ? r.poc_zone : null;
  const div = r.divergence === "bullish" || r.divergence === "bearish" ? r.divergence : null;
  return {
    openTime: r.open_time,
    volume: num(r.volume),
    delta: num(r.delta),
    deltaPct: num(r.delta_pct),
    open: num(r.open_price),
    close: num(r.close_price),
    pocPrice: num(r.poc_price),
    pocBid: num(r.poc_bid),
    pocAsk: num(r.poc_ask),
    pocZone: zone,
    buyImbalances: num(r.buy_imbalances) ?? 0,
    sellImbalances: num(r.sell_imbalances) ?? 0,
    buyStack: stack(r.buy_stack_rows, r.buy_stack_low, r.buy_stack_high),
    sellStack: stack(r.sell_stack_rows, r.sell_stack_low, r.sell_stack_high),
    divergence: div,
    truncated: r.truncated === true,
  };
}

export interface FootprintNote {
  text: string;
  tone: "up" | "down" | "warn" | "muted";
}

const nf = (n: number) => Math.round(n).toLocaleString("de-CH").replace(/’/g, "'");

/** Kurze Hinweise zu einer Kerze, die zuerst ins Auge fallen sollen. */
export function footprintNotes(q: FootprintQuarterView): FootprintNote[] {
  if (q.truncated) return [{ text: "Nachrichtenspitze, nicht ausgewertet", tone: "muted" }];
  const notes: FootprintNote[] = [];
  if (q.buyStack) notes.push({ text: `${q.buyStack.rows} Käufer-Imbalances gestapelt (${nf(q.buyStack.low)}–${nf(q.buyStack.high)})`, tone: "up" });
  if (q.sellStack) notes.push({ text: `${q.sellStack.rows} Verkäufer-Imbalances gestapelt (${nf(q.sellStack.low)}–${nf(q.sellStack.high)})`, tone: "down" });
  if (q.pocZone === "upper_wick") notes.push({ text: "POC im oberen Docht", tone: "warn" });
  if (q.pocZone === "lower_wick") notes.push({ text: "POC im unteren Docht", tone: "warn" });
  if (q.divergence === "bullish") notes.push({ text: "Δ negativ, Schluss höher (Verkäufer aufgesogen?)", tone: "up" });
  if (q.divergence === "bearish") notes.push({ text: "Δ positiv, Schluss tiefer (Käufer aufgesogen?)", tone: "down" });
  return notes;
}
