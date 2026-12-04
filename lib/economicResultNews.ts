import type { ResultHeadline } from "./economicEventResult";

// Gezielte Schlagzeilen-Suche fuer das Ergebnis eines Wirtschaftstermins
// (Toby 04.12.2026: NFP-Resultat-Push kam nicht). Der News-Sammler liest nur
// Bitcoin-Meldungen (Google News "Bitcoin OR BTC ...") und den BLS-Feed, und
// bls.gov sperrt Abrufe aus Rechenzentren (HTTP 403). Am 04.12. stand deshalb
// keine einzige Jobs-Schlagzeile in news_events, obwohl CNBC, Reuters & Co.
// Minuten nach 14:30 berichteten.
//
// Deshalb fragt /api/economic-result/generate, solange ein Ergebnis aussteht
// und news_events nicht reicht, Google News direkt mit einer Suche je Termin.
// Laeuft auf Vercel: keine Supabase-Anfrage, kein Log-Kontingent, nichts
// gespeichert ausser den verwendeten Schlagzeilen im Ergebnis selbst.

export const EVENT_NEWS_QUERY: Record<string, string> = {
  nfp: '"nonfarm payrolls" OR "jobs report" OR "payrolls"',
  cpi: '"consumer price index" OR "CPI report" OR "CPI inflation"',
  pce: '"PCE" inflation OR "personal consumption expenditures"',
  fomc: '"Federal Reserve" rate decision OR FOMC OR Powell',
};

export function eventNewsUrl(eventKey: string): string | null {
  const q = EVENT_NEWS_QUERY[eventKey];
  if (!q) return null;
  return `https://news.google.com/rss/search?q=${encodeURIComponent(`${q} when:1d`)}&hl=en-US&gl=US&ceid=US:en`;
}

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[/g, "")
    .replace(/\]\]>/g, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/** RSS-Eintraege (Titel + Zeit) aus einem Google-News-Feed. */
export function parseNewsRss(xml: string): ResultHeadline[] {
  const out: ResultHeadline[] = [];
  for (const block of xml.match(/<item[\s\S]*?<\/item>/gi) ?? []) {
    const title = /<title>([\s\S]*?)<\/title>/i.exec(block)?.[1];
    const date = /<pubDate>([\s\S]*?)<\/pubDate>/i.exec(block)?.[1];
    if (!title || !date) continue;
    const ms = Date.parse(decode(date));
    if (!Number.isFinite(ms)) continue;
    out.push({ published_at: new Date(ms).toISOString(), title: decode(title).slice(0, 500), title_de: null });
  }
  return out;
}

/** Google News fuer einen Termin abfragen; Fehler = leere Liste (Push wartet weiter). */
export async function fetchEventHeadlines(eventKey: string, fetchImpl: typeof fetch = fetch): Promise<ResultHeadline[]> {
  const url = eventNewsUrl(eventKey);
  if (!url) return [];
  try {
    const res = await fetchImpl(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; NEXUS-News/1.1)", Accept: "application/rss+xml" },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (!res.ok) return [];
    return parseNewsRss(await res.text());
  } catch {
    return [];
  }
}

/** Schlagzeilen aus zwei Quellen zusammenfuehren, gleiche Titel nur einmal. */
export function mergeHeadlines(a: ResultHeadline[], b: ResultHeadline[]): ResultHeadline[] {
  const seen = new Set<string>();
  const out: ResultHeadline[] = [];
  for (const h of [...a, ...b]) {
    const key = h.title.toLowerCase().replace(/\s+-\s+[^-]+$/, "").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(h);
  }
  return out;
}
