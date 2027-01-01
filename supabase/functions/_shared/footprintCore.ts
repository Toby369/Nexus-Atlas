// Footprint-Zusammenfassung je 15m-Kerze aus Einzeltrades (Binance Perp).
// Reines TypeScript ohne Imports, damit Deno (Edge Function collect-footprint)
// und Next.js/Vitest dieselbe Datei nutzen (wie hiddenZoneCore.ts).
//
// Bid = aggressive Verkaeufer (Market-Sell trifft Kauforders), Ask = aggressive
// Kaeufer. Bei Binance heisst isBuyerMaker=true: der Kaeufer war passiv, also
// war der VERKAEUFER aggressiv -> Bid.
//
// Imbalances werden diagonal gerechnet:
//   Kaeufer:   Ask der Zeile / Bid der Zeile DARUNTER   (>= Faktor)
//   Verkaeufer: Bid der Zeile / Ask der Zeile DARUEBER  (>= Faktor)
// Eine Imbalance zaehlt nur, wenn der Zaehler mindestens IMBALANCE_MIN_BTC gross
// ist (0.5 gegen 0 waere sonst "unendlich", aber Rauschen). Drei oder mehr
// aufeinanderfolgende Zeilen derselben Seite heissen gestapelt (Stacked).
// Rein beschreibend, kein Handelssignal (Rueckblick-Tests: kein stabiler Vorteil).

export const FOOTPRINT_ROW_SIZE = 10; // USD je Preiszeile (wie im Chart von Toby)
export const IMBALANCE_FACTOR = 3;
export const IMBALANCE_MIN_BTC = 8;
export const STACK_MIN_ROWS = 3;
export const DIVERGENCE_MIN_DELTA_PCT = 10;

export interface Trade {
  /** Zeitpunkt in ms. */
  t: number;
  price: number;
  qty: number;
  /** Binance isBuyerMaker: true = Verkaeufer aggressiv (Bid). */
  buyerMaker: boolean;
}

export interface FootprintRow {
  /** Untere Kante der Zeile (Vielfaches von rowSize). */
  price: number;
  bid: number;
  ask: number;
}

export interface StackRun {
  rows: number;
  /** Untere Kante der untersten und obere Kante der obersten Zeile des Blocks. */
  low: number;
  high: number;
}

export interface FootprintSummary {
  openTime: string;
  rowSize: number;
  trades: number;
  volume: number;
  delta: number;
  deltaPct: number | null;
  open: number;
  high: number;
  low: number;
  close: number;
  pocPrice: number | null;
  pocBid: number | null;
  pocAsk: number | null;
  /** Wo liegt die POC-Zeile: im oberen/unteren Docht oder im Koerper. */
  pocZone: "upper_wick" | "lower_wick" | "body" | null;
  buyImbalances: number;
  sellImbalances: number;
  buyStack: StackRun | null;
  sellStack: StackRun | null;
  /** bullish: Δ % <= -10 bei steigendem Schluss (Verkaeufer aufgesogen). bearish: Δ % >= +10 bei fallendem Schluss. */
  divergence: "bullish" | "bearish" | null;
  rows: FootprintRow[];
}

function round(n: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/** Trades -> Zeilen (aufsteigend nach Preis), Luecken-Zeilen inklusive (mit 0), damit "darunter/darueber" wirklich benachbart ist. */
export function buildRows(trades: Trade[], rowSize = FOOTPRINT_ROW_SIZE): FootprintRow[] {
  const map = new Map<number, { bid: number; ask: number }>();
  for (const tr of trades) {
    if (!Number.isFinite(tr.price) || !Number.isFinite(tr.qty) || tr.qty <= 0) continue;
    const key = Math.floor(tr.price / rowSize) * rowSize;
    const cell = map.get(key) ?? { bid: 0, ask: 0 };
    if (tr.buyerMaker) cell.bid += tr.qty;
    else cell.ask += tr.qty;
    map.set(key, cell);
  }
  if (map.size === 0) return [];
  const keys = [...map.keys()];
  const lo = Math.min(...keys);
  const hi = Math.max(...keys);
  const rows: FootprintRow[] = [];
  for (let p = lo; p <= hi + 1e-9; p += rowSize) {
    const key = round(p, 6);
    const c = map.get(key) ?? { bid: 0, ask: 0 };
    rows.push({ price: key, bid: c.bid, ask: c.ask });
  }
  return rows;
}

interface ImbalanceFlags {
  buy: boolean[];
  sell: boolean[];
}

/** rows aufsteigend nach Preis (Index 0 = tiefste Zeile). */
export function findImbalances(rows: FootprintRow[], factor = IMBALANCE_FACTOR, minBtc = IMBALANCE_MIN_BTC): ImbalanceFlags {
  const n = rows.length;
  const buy = new Array<boolean>(n).fill(false);
  const sell = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) {
    // Kaeufer: Ask dieser Zeile gegen Bid der Zeile darunter (i-1).
    if (i > 0) {
      const num = rows[i].ask;
      const den = rows[i - 1].bid;
      if (num >= minBtc && num >= factor * den) buy[i] = true;
    }
    // Verkaeufer: Bid dieser Zeile gegen Ask der Zeile darueber (i+1).
    if (i < n - 1) {
      const num = rows[i].bid;
      const den = rows[i + 1].ask;
      if (num >= minBtc && num >= factor * den) sell[i] = true;
    }
  }
  return { buy, sell };
}

/** Laengster Block aufeinanderfolgender Zeilen mit Flag; bei Gleichstand der hoehere. */
export function longestRun(flags: boolean[], rows: FootprintRow[], rowSize = FOOTPRINT_ROW_SIZE): StackRun | null {
  let best: StackRun | null = null;
  let i = 0;
  while (i < flags.length) {
    if (!flags[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < flags.length && flags[j + 1]) j++;
    const len = j - i + 1;
    if (!best || len >= best.rows) best = { rows: len, low: rows[i].price, high: round(rows[j].price + rowSize, 6) };
    i = j + 1;
  }
  return best;
}

export function summarizeFootprint(openTimeMs: number, trades: Trade[], rowSize = FOOTPRINT_ROW_SIZE): FootprintSummary | null {
  const valid = trades.filter((t) => Number.isFinite(t.price) && Number.isFinite(t.qty) && t.qty > 0).sort((a, b) => a.t - b.t);
  if (valid.length === 0) return null;

  const rows = buildRows(valid, rowSize);
  const volume = valid.reduce((s, t) => s + t.qty, 0);
  const askTotal = valid.reduce((s, t) => s + (t.buyerMaker ? 0 : t.qty), 0);
  const delta = askTotal - (volume - askTotal);
  const open = valid[0].price;
  const close = valid[valid.length - 1].price;
  let high = -Infinity;
  let low = Infinity;
  for (const t of valid) {
    if (t.price > high) high = t.price;
    if (t.price < low) low = t.price;
  }

  let poc: FootprintRow | null = null;
  for (const r of rows) {
    if (!poc || r.bid + r.ask >= poc.bid + poc.ask) poc = r; // bei Gleichstand die hoehere Zeile
  }
  let pocZone: FootprintSummary["pocZone"] = null;
  if (poc) {
    const bodyLow = Math.min(open, close);
    const bodyHigh = Math.max(open, close);
    const pocTop = poc.price + rowSize;
    if (poc.price > bodyHigh) pocZone = "upper_wick";
    else if (pocTop < bodyLow) pocZone = "lower_wick";
    else pocZone = "body";
  }

  const flags = findImbalances(rows);
  const deltaPct = volume > 0 ? (delta / volume) * 100 : null;
  let divergence: FootprintSummary["divergence"] = null;
  if (deltaPct !== null) {
    if (deltaPct <= -DIVERGENCE_MIN_DELTA_PCT && close > open) divergence = "bullish";
    else if (deltaPct >= DIVERGENCE_MIN_DELTA_PCT && close < open) divergence = "bearish";
  }

  const buyRun = longestRun(flags.buy, rows, rowSize);
  const sellRun = longestRun(flags.sell, rows, rowSize);

  return {
    openTime: new Date(openTimeMs).toISOString(),
    rowSize,
    trades: valid.length,
    volume: round(volume, 3),
    delta: round(delta, 3),
    deltaPct: deltaPct === null ? null : round(deltaPct, 2),
    open,
    high,
    low,
    close,
    pocPrice: poc ? poc.price : null,
    pocBid: poc ? round(poc.bid, 3) : null,
    pocAsk: poc ? round(poc.ask, 3) : null,
    pocZone,
    buyImbalances: flags.buy.filter(Boolean).length,
    sellImbalances: flags.sell.filter(Boolean).length,
    buyStack: buyRun && buyRun.rows >= STACK_MIN_ROWS ? buyRun : null,
    sellStack: sellRun && sellRun.rows >= STACK_MIN_ROWS ? sellRun : null,
    divergence,
    rows: rows.map((r) => ({ price: r.price, bid: round(r.bid, 1), ask: round(r.ask, 1) })),
  };
}

/** Beginn (ms) der 15m-Fenster, die zum Zeitpunkt nowMs bereits abgeschlossen sind (juengstes zuerst), hoechstens count. */
export function lastClosedQuarters(nowMs: number, count: number, settleMs = 60_000): number[] {
  const Q = 900_000;
  const latestOpen = Math.floor((nowMs - settleMs) / Q) * Q - Q;
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(latestOpen - i * Q);
  return out;
}
