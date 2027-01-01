import { describe, expect, it } from "vitest";
import { footprintNotes, mapFootprintRow } from "./footprintView";

const BASE = {
  open_time: "2026-12-31T10:15:00+00:00",
  volume: "5300.5",
  delta: "-684",
  delta_pct: "-12.9",
  open_price: 50900,
  close_price: 50780,
  poc_price: 50800,
  poc_bid: 460,
  poc_ask: 593,
  poc_zone: "body",
  buy_imbalances: 2,
  sell_imbalances: 0,
  buy_stack_rows: null,
  buy_stack_low: null,
  buy_stack_high: null,
  sell_stack_rows: null,
  sell_stack_low: null,
  sell_stack_high: null,
  divergence: null,
  truncated: false,
};

describe("mapFootprintRow", () => {
  it("wandelt Zahlen-Strings der Datenbank um und uebernimmt die Felder", () => {
    const q = mapFootprintRow(BASE)!;
    expect(q.volume).toBeCloseTo(5300.5, 6);
    expect(q.deltaPct).toBeCloseTo(-12.9, 6);
    expect(q.pocZone).toBe("body");
    expect(q.buyStack).toBeNull();
    expect(q.truncated).toBe(false);
  });

  it("liest gestapelte Blöcke nur, wenn alle drei Felder da sind", () => {
    expect(mapFootprintRow({ ...BASE, buy_stack_rows: 3, buy_stack_low: 48740, buy_stack_high: 48770 })!.buyStack).toEqual({ rows: 3, low: 48740, high: 48770 });
    expect(mapFootprintRow({ ...BASE, buy_stack_rows: 3, buy_stack_low: 48740 })!.buyStack).toBeNull();
  });

  it("weist ungueltige Zeit ab und ignoriert unbekannte Enum-Werte", () => {
    expect(mapFootprintRow({ ...BASE, open_time: "kaputt" })).toBeNull();
    const q = mapFootprintRow({ ...BASE, poc_zone: "irgendwo", divergence: "x" })!;
    expect(q.pocZone).toBeNull();
    expect(q.divergence).toBeNull();
  });
});

describe("footprintNotes", () => {
  it("nennt gestapelte Imbalances mit Preisgrenzen, POC im Docht und Divergenz", () => {
    const q = mapFootprintRow({
      ...BASE,
      poc_zone: "upper_wick",
      buy_stack_rows: 3,
      buy_stack_low: 48740,
      buy_stack_high: 48770,
      divergence: "bearish",
    })!;
    const texts = footprintNotes(q).map((n) => n.text);
    expect(texts).toContain("3 Käufer-Imbalances gestapelt (48'740–48'770)");
    expect(texts).toContain("POC im oberen Docht");
    expect(texts.some((t) => t.startsWith("Δ positiv, Schluss tiefer"))).toBe(true);
  });

  it("zeigt bei Nachrichtenspitzen nur den Hinweis und sonst nichts", () => {
    const q = mapFootprintRow({ ...BASE, truncated: true, buy_stack_rows: 3, buy_stack_low: 1, buy_stack_high: 2 })!;
    expect(footprintNotes(q)).toEqual([{ text: "Nachrichtenspitze, nicht ausgewertet", tone: "muted" }]);
  });

  it("liefert keine Hinweise bei einer unauffaelligen Kerze", () => {
    expect(footprintNotes(mapFootprintRow(BASE)!)).toEqual([]);
  });
});
