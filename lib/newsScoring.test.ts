import { describe, expect, it } from "vitest";
import { analyseNews, clampPublished } from "../supabase/functions/_shared/newsScoring";

// Echte Schlagzeilen vom 3.12.2026, die vorher als neutral (0) bewertet wurden.
describe("analyseNews: Crash-Meldungen", () => {
  const bearish = [
    "IBIT Plunges as NSA Encryption Push Rattles Crypto Investors - Benzinga",
    "Stocks fall and bitcoin tumbles as security and Nvidia fears weigh - Yahoo Finance",
    "Bitcoin falls below $51,000 after BlackRock-led ETF inflow - Crypto Briefing",
    "Bitcoin fällt unter 53.000 US-Dollar: Strategy und Coinbase geben nach",
    "Bitcoin und Ethereum stürzen ab – Algorand dreht auf",
    "Krypto-Markt bricht nach Berichten über KI-Fortschritte ein",
    "Strategy Stock Plunges 18% To Lowest Since Early 2024 - Bitcoin Magazine",
    "Bitcoin drops to $50,855 after record ETF outflows - Crypto News",
  ];
  it.each(bearish)("bearish: %s", (title) => {
    const a = analyseNews(title);
    expect(a.market_direction).toBe("bearish");
    expect(a.btc_impact_score).toBeLessThan(0);
  });

  it("Crash-Meldung zu Krypto ist marktbewegend", () => {
    expect(analyseNews("IBIT Plunges as NSA Encryption Push Rattles Crypto Investors").is_market_moving).toBe(true);
  });

  it("'inflow' im Crash-Titel dreht die Richtung nicht", () => {
    expect(analyseNews("Bitcoin falls below $51,000 after BlackRock-led ETF inflow").market_direction).toBe("bearish");
  });

  it("gemischte Meldung bleibt neutral", () => {
    expect(analyseNews("Key facts: Bitcoin falls, rebounds; ETF inflows end outflow streak").market_direction).toBe("neutral");
  });

  it("Kursanstieg ist bullish", () => {
    expect(analyseNews("Bitcoin surges as ETF inflows jump").market_direction).toBe("bullish");
  });
});

describe("analyseNews: Kategorie nur bei ganzen Woertern", () => {
  it("'security' ist nicht SEC, 'software' nicht Krieg", () => {
    expect(analyseNews("New security software released").category).toBe("other");
  });
  it("NSA/Quantum zaehlt als Krypto-Risiko, nicht als Fed", () => {
    expect(analyseNews("IBIT Plunges as NSA Encryption Push Rattles Crypto Investors").category).toBe("crypto");
  });
  it("Fed bleibt Fed", () => {
    expect(analyseNews("Fed signals rate cut in December").category).toBe("fed");
  });
  it("HTML-Entities stoeren nicht", () => {
    expect(analyseNews("Bitcoin-Kryptografie in Gefahr? Experte: &#8220;Bedroht ist eher der Kurs&#8220;").market_direction).toBe("neutral");
  });
});

describe("clampPublished", () => {
  const now = Date.UTC(2026, 11, 3, 12, 0, 0);
  it("kappt Zukunftsdaten auf jetzt", () => {
    expect(clampPublished(new Date("2026-12-16T12:00:00Z"), now).getTime()).toBe(now);
  });
  it("laesst normale und leicht vorgehende Zeiten stehen", () => {
    const d = new Date(now + 5 * 60 * 1000);
    expect(clampPublished(d, now)).toBe(d);
    const old = new Date("2026-12-01T00:00:00Z");
    expect(clampPublished(old, now)).toBe(old);
  });
});
