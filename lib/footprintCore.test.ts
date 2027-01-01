import { describe, expect, it } from "vitest";
import {
  buildRows,
  findImbalances,
  lastClosedQuarters,
  longestRun,
  summarizeFootprint,
  type Trade,
} from "../supabase/functions/_shared/footprintCore";

// Leiter der Kerze 30.12.2026 07:00 (5m), Zeilen zu 10 $: [untere Kante, Bid, Ask]
const LADDER: [number, number, number][] = [
  [48720, 17.8, 39],
  [48730, 11.4, 28.6],
  [48740, 11, 36.8],
  [48750, 0, 34.3],
  [48760, 22.5, 61.6],
  [48770, 26.8, 50.2],
];

function tradesFromLadder(ladder: [number, number, number][], t0 = 0): Trade[] {
  const out: Trade[] = [];
  let t = t0;
  for (const [price, bid, ask] of ladder) {
    if (bid > 0) out.push({ t: t++, price: price + 5, qty: bid, buyerMaker: true });
    if (ask > 0) out.push({ t: t++, price: price + 5, qty: ask, buyerMaker: false });
  }
  return out;
}

describe("buildRows", () => {
  it("ordnet isBuyerMaker=true dem Bid (aggressive Verkaeufer) zu, false dem Ask", () => {
    const rows = buildRows([
      { t: 1, price: 100.4, qty: 2, buyerMaker: true },
      { t: 2, price: 100.9, qty: 3, buyerMaker: false },
    ]);
    expect(rows).toEqual([{ price: 100, bid: 2, ask: 3 }]);
  });

  it("fuellt Luecken-Zeilen mit 0, damit darunter/darueber benachbart bleibt", () => {
    const rows = buildRows([
      { t: 1, price: 100, qty: 1, buyerMaker: true },
      { t: 2, price: 125, qty: 1, buyerMaker: false },
    ]);
    expect(rows.map((r) => r.price)).toEqual([100, 110, 120]);
    expect(rows[1]).toEqual({ price: 110, bid: 0, ask: 0 });
  });

  it("ignoriert ungueltige Trades", () => {
    expect(buildRows([{ t: 1, price: Number.NaN, qty: 1, buyerMaker: true }, { t: 2, price: 5, qty: 0, buyerMaker: true }])).toEqual([]);
  });
});

describe("findImbalances / longestRun (Beispiel 30.12.2026 07:00)", () => {
  const rows = buildRows(tradesFromLadder(LADDER));

  it("findet drei Kaeufer-Imbalances in Folge: 48740, 48750, 48760", () => {
    const f = findImbalances(rows);
    const hits = rows.filter((_, i) => f.buy[i]).map((r) => r.price);
    expect(hits).toEqual([48740, 48750, 48760]);
    expect(f.sell.some(Boolean)).toBe(false);
  });

  it("gibt den gestapelten Block mit Preisgrenzen zurueck", () => {
    const f = findImbalances(rows);
    expect(longestRun(f.buy, rows)).toEqual({ rows: 3, low: 48740, high: 48770 });
  });

  it("verlangt eine Mindestgroesse des Zaehlers (0.5 gegen 0 ist keine Imbalance)", () => {
    const small = buildRows([
      { t: 1, price: 105, qty: 0.5, buyerMaker: false },
      { t: 2, price: 95, qty: 0, buyerMaker: true },
    ]);
    expect(findImbalances(small).buy.some(Boolean)).toBe(false);
  });

  it("rechnet Verkaeufer spiegelbildlich: Bid gegen Ask der Zeile darueber", () => {
    // oben nach unten: A(15|10) B(36|9) C(40|12) D(38|11) E(14|20); als aufsteigende Preise D..A
    const ladder: [number, number, number][] = [
      [100, 14, 20], // E
      [110, 38, 11], // D
      [120, 40, 12], // C
      [130, 36, 9], // B
      [140, 15, 10], // A
    ];
    const r = buildRows(tradesFromLadder(ladder));
    const f = findImbalances(r);
    expect(r.filter((_, i) => f.sell[i]).map((x) => x.price)).toEqual([110, 120, 130]);
    expect(longestRun(f.sell, r)).toEqual({ rows: 3, low: 110, high: 140 });
  });
});

describe("summarizeFootprint", () => {
  it("liefert Volumen, Delta, POC, gestapelte Kaeufer-Imbalance und Zeilen", () => {
    const s = summarizeFootprint(Date.UTC(2026, 11, 30, 6, 0), tradesFromLadder(LADDER));
    expect(s).not.toBeNull();
    expect(s!.openTime).toBe("2026-12-30T06:00:00.000Z");
    const vol = LADDER.reduce((a, [, b, k]) => a + b + k, 0);
    const ask = LADDER.reduce((a, [, , k]) => a + k, 0);
    expect(s!.volume).toBeCloseTo(vol, 3);
    expect(s!.delta).toBeCloseTo(ask - (vol - ask), 3);
    expect(s!.pocPrice).toBe(48760);
    expect(s!.pocAsk).toBeCloseTo(61.6, 3);
    expect(s!.buyImbalances).toBe(3);
    expect(s!.buyStack).toEqual({ rows: 3, low: 48740, high: 48770 });
    expect(s!.sellStack).toBeNull();
    expect(s!.rows).toHaveLength(6);
  });

  it("erkennt den POC im oberen Docht und Divergenz", () => {
    // Open 100, viel Volumen bei 150 (Docht), Schluss 95 -> rot; Δ positiv (Kaeufer oben aufgesogen)
    const trades: Trade[] = [
      { t: 1, price: 100, qty: 1, buyerMaker: false },
      { t: 2, price: 155, qty: 60, buyerMaker: false },
      { t: 3, price: 155, qty: 20, buyerMaker: true },
      { t: 4, price: 95, qty: 1, buyerMaker: true },
    ];
    const s = summarizeFootprint(0, trades)!;
    expect(s.pocPrice).toBe(150);
    expect(s.pocZone).toBe("upper_wick");
    expect(s.deltaPct).toBeGreaterThan(10);
    expect(s.close).toBeLessThan(s.open);
    expect(s.divergence).toBe("bearish");
  });

  it("erkennt bullische Divergenz: Δ % <= -10 bei steigendem Schluss", () => {
    const trades: Trade[] = [
      { t: 1, price: 100, qty: 30, buyerMaker: true },
      { t: 2, price: 101, qty: 10, buyerMaker: false },
      { t: 3, price: 112, qty: 5, buyerMaker: false },
    ];
    const s = summarizeFootprint(0, trades)!;
    expect(s.divergence).toBe("bullish");
  });

  it("liefert null ohne gueltige Trades", () => {
    expect(summarizeFootprint(0, [])).toBeNull();
  });
});

describe("lastClosedQuarters", () => {
  it("nimmt nur abgeschlossene Fenster, juengstes zuerst", () => {
    const now = Date.UTC(2026, 11, 31, 12, 16, 30);
    const q = lastClosedQuarters(now, 3).map((t) => new Date(t).toISOString());
    expect(q).toEqual(["2026-12-31T12:00:00.000Z", "2026-12-31T11:45:00.000Z", "2026-12-31T11:30:00.000Z"]);
  });

  it("wartet eine Minute, bevor ein Fenster als abgeschlossen gilt", () => {
    const now = Date.UTC(2026, 11, 31, 12, 15, 30); // 12:15:30 -> 12:00er Fenster noch nicht "gesetzt"
    expect(new Date(lastClosedQuarters(now, 1)[0]).toISOString()).toBe("2026-12-31T11:45:00.000Z");
  });
});
