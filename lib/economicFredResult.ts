// Offizielle Zahl eines Wirtschaftstermins aus FRED (Toby 04.12.2026): Der
// Termin kommt aus FRED (collect-economic-calendar), der Wert selbst auch --
// collect-macro holt PAYEMS, UNRATE, CPIAUCSL und PCEPI alle 30 Min nach
// macro_snapshots. Neu eingetragen ist er 30-60 Min nach der Veroeffentlichung
// (NFP 04.12.: 14:30 -> 15:30, PCE 25.11.: 14:30 -> 15:01 Schweizer Zeit).
//
// Rolle: Absicherung, falls keine Schlagzeilen kommen (NFP 04.12.: BLS sperrt,
// News-Sammler liest nur Bitcoin), und harte Zahl fuer die KI-Einordnung.
// Die Erwartung (Konsens) liefert FRED nicht -- die steht nur in den
// Schlagzeilen. Darum entscheidet die KI ohne Schlagzeilen vorsichtig (siehe
// Prompt "economic-event-result"); frueher ergab Index gegen Vormonat bei CPI
// praktisch immer "baerisch" (14.10.2026).

/** FRED-Serien je Termin; die erste ist Pflicht, weitere ergaenzen. FOMC: keine. */
export const EVENT_FRED_SERIES: Record<string, string[]> = {
  nfp: ["PAYEMS", "UNRATE"],
  cpi: ["CPIAUCSL"],
  pce: ["PCEPI"],
};

export interface MacroObservation {
  symbol: string;
  timestamp_utc: string;
  last_price: number | string | null;
  prev_close: number | string | null;
  market_time_utc: string | null;
}

export interface FredFact {
  serie: string;
  bezeichnung: string;
  /** Berichtsmonat, z.B. "2026-11". */
  monat: string;
  /** Kurzer deutscher Text fuer KI und Ersatz-Zusammenfassung. */
  text: string;
}

function num(v: number | string | null): number | null {
  if (v === null) return null;
  const n = typeof v === "number" ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

/** Schweizer Tausendertrennung mit Vorzeichen, z.B. "−6'000" oder "+165'000". */
export function formatSignedThousands(n: number): string {
  const rounded = Math.round(n);
  const abs = Math.abs(rounded)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, "'");
  if (rounded === 0) return "0";
  return `${rounded < 0 ? "−" : "+"}${abs}`;
}

function formatSignedPct(n: number, digits: number): string {
  const s = Math.abs(n).toFixed(digits);
  if (Number(s) === 0) return `${(0).toFixed(digits)} %`;
  return `${n < 0 ? "−" : "+"}${s} %`;
}

const MONATE = ["Jan.", "Feb.", "März", "April", "Mai", "Juni", "Juli", "Aug.", "Sept.", "Okt.", "Nov.", "Dez."];

function monthLabel(monat: string): string {
  const m = Number(monat.slice(5, 7));
  return MONATE[m - 1] ?? monat;
}

interface Pair {
  before: MacroObservation | null;
  after: MacroObservation;
}

/**
 * Neuer Wert einer Serie: der juengste Eintrag seit dem Termin, dessen
 * Berichtsmonat neuer ist als der vor dem Termin bekannte.
 */
function newValue(rows: MacroObservation[], symbol: string, markMs: number): Pair | null {
  const own = rows
    .filter((r) => r.symbol === symbol && r.market_time_utc && num(r.last_price) !== null)
    .sort((a, b) => new Date(a.timestamp_utc).getTime() - new Date(b.timestamp_utc).getTime());
  const before = own.filter((r) => new Date(r.timestamp_utc).getTime() < markMs).at(-1) ?? null;
  // Berichtsmonat als "YYYY-MM" vergleichen (unabhaengig vom Zeitformat).
  const beforePeriod = before?.market_time_utc?.slice(0, 7) ?? null;
  const after = own
    .filter((r) => new Date(r.timestamp_utc).getTime() >= markMs)
    .filter((r) => beforePeriod !== null && r.market_time_utc!.slice(0, 7) > beforePeriod)
    .at(-1);
  return after ? { before, after } : null;
}

function describe(symbol: string, { before, after }: Pair): FredFact | null {
  const value = num(after.last_price)!;
  const prev = num(after.prev_close);
  const monat = after.market_time_utc!.slice(0, 7);
  const label = monthLabel(monat);
  if (symbol === "PAYEMS") {
    if (prev === null) return null;
    // FRED-Werte in Tausend Stellen.
    let text = `Stellen ausserhalb der Landwirtschaft ${label}: ${formatSignedThousands((value - prev) * 1000)}`;
    const oldPrev = before ? num(before.last_price) : null;
    if (oldPrev !== null) {
      const revision = (prev - oldPrev) * 1000;
      if (Math.abs(revision) >= 1000) text += ` (Vormonat revidiert um ${formatSignedThousands(revision)})`;
    }
    return { serie: symbol, bezeichnung: "Nonfarm Payrolls", monat, text };
  }
  if (symbol === "UNRATE") {
    const vor = prev !== null ? `, Vormonat ${prev.toFixed(1)} %` : "";
    return { serie: symbol, bezeichnung: "Arbeitslosenquote", monat, text: `Arbeitslosenquote ${label}: ${value.toFixed(1)} %${vor}` };
  }
  if (symbol === "CPIAUCSL" || symbol === "PCEPI") {
    if (prev === null || prev === 0) return null;
    const name = symbol === "CPIAUCSL" ? "Verbraucherpreise (CPI)" : "PCE-Preisindex";
    const mom = ((value - prev) / prev) * 100;
    return { serie: symbol, bezeichnung: name, monat, text: `${name} ${label}: ${formatSignedPct(mom, 2)} zum Vormonat` };
  }
  return null;
}

/**
 * Offizielle Zahlen zum Termin, sobald FRED sie eingetragen hat; sonst null.
 * Die erste Serie je Termin muss neu sein, weitere nur, wenn sie denselben
 * Berichtsmonat haben (z.B. UNRATE zum NFP).
 */
export function findFredFacts(eventKey: string, rows: MacroObservation[], markMs: number): FredFact[] | null {
  const series = EVENT_FRED_SERIES[eventKey];
  if (!series) return null;
  const [main, ...extra] = series;
  const mainPair = newValue(rows, main, markMs);
  if (!mainPair) return null;
  const mainFact = describe(main, mainPair);
  if (!mainFact) return null;
  const facts = [mainFact];
  for (const symbol of extra) {
    const pair = newValue(rows, symbol, markMs);
    const fact = pair ? describe(symbol, pair) : null;
    if (fact && fact.monat === mainFact.monat) facts.push(fact);
  }
  return facts;
}
