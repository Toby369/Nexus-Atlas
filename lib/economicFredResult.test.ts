import { describe, expect, it } from "vitest";
import { findFredFacts, formatSignedThousands, type MacroObservation } from "./economicFredResult";

// NFP 04.12.2026, 08:30 ET = 13:30 UTC. Werte wie in macro_snapshots.
const MARK = Date.parse("2026-12-04T13:30:00Z");

function row(symbol: string, ts: string, last: string, prev: string, month: string): MacroObservation {
  return { symbol, timestamp_utc: ts, last_price: last, prev_close: prev, market_time_utc: `${month}-01 00:00:00+00` };
}

const PAYEMS_BEFORE = row("PAYEMS", "2026-12-04T13:00:25Z", "159293", "159128", "2026-10");
// Erfasst kurz nach dem Termin, FRED hat aber noch den alten Monat.
const PAYEMS_STALE = row("PAYEMS", "2026-12-04T13:30:25Z", "159293", "159128", "2026-10");
const PAYEMS_AFTER = row("PAYEMS", "2026-12-04T14:30:29Z", "159209", "159215", "2026-11");

describe("findFredFacts", () => {
  it("NFP 04.12.: −6'000 Stellen, Vormonat um −78'000 revidiert", () => {
    const facts = findFredFacts("nfp", [PAYEMS_BEFORE, PAYEMS_STALE, PAYEMS_AFTER], MARK);
    expect(facts).toHaveLength(1);
    expect(facts![0].monat).toBe("2026-11");
    expect(facts![0].text).toBe("Stellen ausserhalb der Landwirtschaft Nov.: −6'000 (Vormonat revidiert um −78'000)");
  });

  it("noch kein neuer Monat seit dem Termin: null", () => {
    expect(findFredFacts("nfp", [PAYEMS_BEFORE, PAYEMS_STALE], MARK)).toBeNull();
  });

  it("ohne Wert vor dem Termin kein Vergleich: null", () => {
    expect(findFredFacts("nfp", [PAYEMS_AFTER], MARK)).toBeNull();
  });

  it("Arbeitslosenquote kommt mit, wenn derselbe Monat", () => {
    const rows = [
      PAYEMS_BEFORE,
      PAYEMS_AFTER,
      row("UNRATE", "2026-12-04T13:00:00Z", "4.1", "4.2", "2026-10"),
      row("UNRATE", "2026-12-04T14:30:29Z", "4.0", "4.1", "2026-11"),
    ];
    const facts = findFredFacts("nfp", rows, MARK)!;
    expect(facts.map((f) => f.text)).toEqual([
      "Stellen ausserhalb der Landwirtschaft Nov.: −6'000 (Vormonat revidiert um −78'000)",
      "Arbeitslosenquote Nov.: 4.0 %, Vormonat 4.1 %",
    ]);
  });

  it("CPI 10.11.: Veränderung zum Vormonat in Prozent", () => {
    const mark = Date.parse("2026-11-10T14:30:00Z");
    const rows = [
      row("CPIAUCSL", "2026-11-10T14:01:01Z", "336.298", "334.131", "2026-09"),
      row("CPIAUCSL", "2026-11-10T14:30:34Z", "337.476", "336.298", "2026-10"),
    ];
    expect(findFredFacts("cpi", rows, mark)![0].text).toBe("Verbraucherpreise (CPI) Okt.: +0.35 % zum Vormonat");
  });

  it("FOMC hat keine FRED-Serie", () => {
    expect(findFredFacts("fomc", [PAYEMS_AFTER], MARK)).toBeNull();
  });
});

describe("formatSignedThousands", () => {
  it("Schweizer Trennung mit Vorzeichen", () => {
    expect(formatSignedThousands(-6000)).toBe("−6'000");
    expect(formatSignedThousands(165000)).toBe("+165'000");
    expect(formatSignedThousands(0)).toBe("0");
  });
});
