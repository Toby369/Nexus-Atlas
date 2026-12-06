// Gemeinsame, deterministische News-Bewertung fuer nexus-news-collector und
// nexus-news-analyst. Vorher hatten beide eigene Regellisten; der Analyst hat
// die Werte des Collectors alle 15 Minuten ueberschrieben.
//
// Regeln:
// - Begriffe gelten als ganze Woerter ("sec" trifft nicht "security",
//   "war" nicht "software"). Ein "*" am Ende erlaubt Endungen
//   ("plunge*" trifft plunges, plunged).
// - Kursbewegungs-Woerter (falls, plunges, surges ...) zaehlen doppelt, Fluss-
//   Woerter (inflow, outflow) einfach: "Bitcoin falls ... after ETF inflow"
//   ist bearish, nicht bullish.
// - Reine Funktionen, keine Deno-/Node-Abhaengigkeit (Test in lib/newsScoring.test.ts).

export type NewsAnalysis = {
  category: string;
  market_direction: "bullish" | "bearish" | "neutral";
  impact_score: number;
  relevance_score: number;
  btc_impact_score: number;
  is_market_moving: boolean;
  horizon: "short_term" | "medium_term";
  confidence_score: number;
  mechanism: string;
};

const ENTITIES: Record<string, string> = {
  "&amp;": "&", "&quot;": '"', "&#39;": "'", "&#x27;": "'", "&nbsp;": " ",
  "&#8220;": '"', "&#8221;": '"', "&#8222;": '"', "&#8216;": "'", "&#8217;": "'",
};

export function normalizeText(s: string): string {
  return s
    .replace(/&#?\w+;/g, (m) => ENTITIES[m] ?? " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const cache = new Map<string, RegExp>();
function termRegex(term: string): RegExp {
  let re = cache.get(term);
  if (!re) {
    const prefix = term.endsWith("*");
    const raw = (prefix ? term.slice(0, -1) : term).replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    // Wortgrenze per Lookaround, damit auch ae/oe/ue/ss zaehlen (\b kennt sie nicht).
    re = new RegExp(`(?<![a-zäöüß0-9])${raw}${prefix ? "" : "(?![a-zäöüß0-9])"}`);
    cache.set(term, re);
  }
  return re;
}

function has(text: string, term: string): boolean {
  return termRegex(term).test(text);
}
function count(text: string, terms: string[]): number {
  return terms.filter((t) => has(text, t)).length;
}

// [Begriff, Kategorie, Wirkung]. Hoechste Wirkung gewinnt.
const CATEGORY_RULES: [string, string, number][] = [
  ["fed", "fed", 95], ["fomc", "fed", 95], ["powell", "fed", 90], ["federal reserve", "fed", 95],
  ["interest rate*", "fed", 90], ["rate hike*", "fed", 90], ["rate cut*", "fed", 90],
  ["leitzins*", "fed", 90], ["zinsentscheid*", "fed", 90],
  ["treasury", "treasury", 90], ["treasuries", "treasury", 85], ["buyback*", "treasury", 95],
  ["cpi", "cpi", 95], ["consumer price*", "cpi", 90], ["inflation*", "cpi", 85],
  ["etf", "etf", 90], ["etfs", "etf", 90], ["etf-*", "etf", 90],
  ["sec", "regulation", 85],
  ["quantum*", "crypto", 85], ["nsa", "crypto", 85], ["quanten*", "crypto", 85],
  ["bitcoin*", "crypto", 70], ["btc", "crypto", 70], ["crypto*", "crypto", 65], ["krypto*", "crypto", 65],
  ["iran", "geopolitics", 85], ["israel", "geopolitics", 85], ["war", "geopolitics", 85], ["krieg", "geopolitics", 85],
  ["tariff*", "macro", 80], ["zoll*", "macro", 80], ["jobs", "macro", 75], ["employment", "macro", 75],
  ["liquidity", "macro", 85], ["liquidität", "macro", 85],
];

// Kursbewegung (Gewicht 2)
const BEAR_MOVE = [
  "crash*", "plunge*", "tumble*", "plummet*", "meltdown", "collapse*", "slump*", "sink*", "sinks",
  "sell-off", "selloff", "panic*", "slide*", "loses steam", "lose steam", "struggles", "fails to", "fail to",
  "down today", "price down", "is down", "weigh*", "rückschlag", "abverkauf", "rekordtief", "falls", "fall", "fell", "drops", "drop", "dropped", "slips", "slid", "slides",
  "breaks below", "falls below", "lowest since", "two-year low", "record low",
  "stürz*", "absturz", "abstürz*", "bricht ein", "bricht nach", "einbruch", "fällt", "fallen", "verliert",
];
const BULL_MOVE = [
  "surge*", "soar*", "rally", "rallies", "jumps", "jump", "skyrocket*", "rebound*", "recover*", "all-time high",
  "steigt", "springt", "erholt*", "rekordhoch",
];
// Faktoren (Gewicht 1)
const BEAR_FACTOR = [
  "outflow*", "rate hike*", "hawkish", "rejection", "rejects", "ban", "bans", "sanctions", "yield rises", "yields rise",
  "inflation rises", "liquidation*", "hack*", "exploit*", "lawsuit", "fears", "fear", "warning", "warns",
  "loss", "losses", "abfluss", "abflüsse", "abflüssen", "warnung", "verbot", "verlust*",
];
const BULL_FACTOR = [
  "inflow*", "buyback*", "liquidity", "dovish", "rate cut*", "rate reduction", "approval", "approves", "approved",
  "easing", "stimulus", "lower yields", "yield falls", "yields fall",
  "zufluss", "zuflüsse", "zuflüssen", "zinssenkung*",
];

export function analyseNews(title: string, summary = ""): NewsAnalysis {
  const text = normalizeText(`${title} ${summary}`);
  // Kategorie/Wirkung nach Titel + Zusammenfassung, Richtung bevorzugt nach Titel.
  let category = "other";
  let impact = 20;
  for (const [term, cat, score] of CATEGORY_RULES) {
    if (score > impact && has(text, term)) {
      impact = score;
      category = cat;
    }
  }

  const head = normalizeText(title);
  const bearMove = count(head, BEAR_MOVE);
  const bullMove = count(head, BULL_MOVE);
  // "... despite ETF inflows", "outweighing ETF rebound", "inflows didn't stop the slide":
  // der Zufluss/die Erholung ist hier die Nebensache, nicht die Richtung.
  const dismissive = count(head, ["despite", "outweigh*", "didn't", "didnt", "doesn't", "not enough"]) > 0;
  const bear = bearMove * 2 + count(text, BEAR_FACTOR);
  const bull = dismissive && bearMove > 0 ? 0 : bullMove * 2 + count(text, BULL_FACTOR);

  // Crash-/Squeeze-Meldung zu Krypto/ETF: immer marktbewegend, nie "ruhig".
  const marketRelevant = category !== "other";
  if (marketRelevant && (bearMove > 0 || bullMove > 0)) impact = Math.max(impact, 80);

  const diff = Math.abs(bull - bear);
  const dir: NewsAnalysis["market_direction"] = bull > bear ? "bullish" : bear > bull ? "bearish" : "neutral";
  const magnitude = dir === "neutral" ? 0 : Math.min(90, 45 + 10 * diff);
  const btc = dir === "bullish" ? magnitude : dir === "bearish" ? -magnitude : 0;

  const mechanism = has(text, "buyback*")
    ? "Treasury liquidity support → long-end yields lower → financial conditions/risk assets improve"
    : has(text, "quantum*") || has(text, "nsa")
      ? "Security/Quantum-Risiko → Vertrauen in Bitcoin-Kryptografie → Verkaufsdruck/Risikoabschlag"
      : category === "etf"
        ? "ETF flows/regulatory decision → spot demand/positioning"
        : category === "fed" || category === "cpi"
          ? "Interest-rate expectations → yields/USD → risk assets"
          : "Macro/geopolitical transmission → risk sentiment";

  return {
    category,
    market_direction: dir,
    impact_score: Math.min(100, impact),
    relevance_score: Math.min(100, impact),
    btc_impact_score: btc,
    is_market_moving: impact >= 75,
    horizon: impact >= 90 ? "short_term" : "medium_term",
    confidence_score: category === "other" ? 65 : 90,
    mechanism,
  };
}

// Veroeffentlichungsdatum absichern: Zukunftsdaten (Archivmeldungen mit falschem
// Datum, z. B. SEC 1997) werden auf "jetzt" gekappt statt ganz oben einzusortieren.
export function clampPublished(d: Date, now = Date.now(), toleranceMs = 10 * 60 * 1000): Date {
  return d.getTime() > now + toleranceMs ? new Date(now) : d;
}
