import { describe, expect, it, vi } from "vitest";
import { matchResultHeadlines, headlinesReady } from "./economicEventResult";
import { eventNewsUrl, fetchEventHeadlines, mergeHeadlines, parseNewsRss } from "./economicResultNews";

// Aufbau wie die echte Google-News-Antwort vom 04.12.2026 (gekuerzt).
const RSS = `<?xml version="1.0"?><rss><channel><title>"nonfarm payrolls" - Google News</title>
<item><title>Labor market slams on brakes as jobs fell by 6,000 in November; unemployment at 4% - CNBC</title>
<link>https://news.google.com/x1</link><pubDate>Fri, 04 Dec 2026 13:35:10 GMT</pubDate></item>
<item><title>VIEW Soft November jobs report complicates Fed math - Reuters</title>
<link>https://news.google.com/x2</link><pubDate>Fri, 04 Dec 2026 13:41:00 GMT</pubDate></item>
<item><title><![CDATA[Payrolls preview: what to expect &amp; why]]></title>
<link>https://news.google.com/x3</link><pubDate>Thu, 03 Dec 2026 18:00:00 GMT</pubDate></item>
<item><title>ohne Datum</title></item>
</channel></rss>`;

const MARK = Date.parse("2026-12-04T13:30:00Z");

describe("Ergebnis-Schlagzeilen aus Google News", () => {
  it("liest Titel und Zeit, Entities und CDATA aufgeloest", () => {
    const h = parseNewsRss(RSS);
    expect(h).toHaveLength(3);
    expect(h[0]).toEqual({
      published_at: "2026-12-04T13:35:10.000Z",
      title: "Labor market slams on brakes as jobs fell by 6,000 in November; unemployment at 4% - CNBC",
      title_de: null,
    });
    expect(h[2].title).toBe("Payrolls preview: what to expect & why");
  });

  it("04.12.: NFP-Schlagzeilen nach dem Termin zaehlen, Vorschau vom Vortag nicht", () => {
    const matched = matchResultHeadlines("nfp", parseNewsRss(RSS), MARK);
    expect(matched).toHaveLength(2);
    expect(matched[0].title.endsWith("CNBC")).toBe(true);
    expect(matched[1].title.endsWith("Reuters")).toBe(true);
    expect(headlinesReady(matched, Date.parse("2026-12-04T15:00:00Z"))).toBe(true);
  });

  it("NFP-Muster erkennt auch 'adds 165,000 jobs' und 'employment report'", () => {
    const news = ["US Adds 165,000 Jobs in October", "Employment report beats", "Bitcoin miners: millions of jobs"].map((title) => ({
      title,
      title_de: null,
      published_at: "2026-12-04T13:40:00Z",
    }));
    expect(matchResultHeadlines("nfp", news, MARK).map((n) => n.title)).toEqual([
      "US Adds 165,000 Jobs in October",
      "Employment report beats",
    ]);
  });

  it("Suche je Termin, unbekannter Termin ohne Abruf", async () => {
    expect(eventNewsUrl("nfp")).toContain("news.google.com/rss/search?q=");
    expect(eventNewsUrl("xyz")).toBeNull();
    const f = vi.fn(async () => new Response(RSS, { status: 200 }));
    expect(await fetchEventHeadlines("nfp", f as unknown as typeof fetch)).toHaveLength(3);
    expect(await fetchEventHeadlines("xyz", f as unknown as typeof fetch)).toEqual([]);
    expect(f).toHaveBeenCalledTimes(1);
    const bad = vi.fn(async () => new Response("nein", { status: 503 }));
    expect(await fetchEventHeadlines("nfp", bad as unknown as typeof fetch)).toEqual([]);
    const boom = vi.fn(async () => {
      throw new Error("offline");
    });
    expect(await fetchEventHeadlines("nfp", boom as unknown as typeof fetch)).toEqual([]);
  });

  it("gleiche Meldung aus beiden Quellen nur einmal", () => {
    const a = [{ title: "Jobs report misses - CNBC", title_de: null, published_at: "2026-12-04T13:40:00Z" }];
    const b = [
      { title: "Jobs report misses - Yahoo", title_de: null, published_at: "2026-12-04T13:41:00Z" },
      { title: "Payrolls fall", title_de: null, published_at: "2026-12-04T13:42:00Z" },
    ];
    expect(mergeHeadlines(a, b).map((h) => h.title)).toEqual(["Jobs report misses - CNBC", "Payrolls fall"]);
  });
});
