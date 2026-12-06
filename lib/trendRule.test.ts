import { describe, expect, it } from "vitest";
import type { Candle } from "@/lib/candles";
import { allowedSide, evaluateRuleTrade, summarizeRule, trendAt } from "./trendRule";

const H = 3_600_000;
const T0 = Date.parse("2026-12-01T00:00:00Z");

function series(closes: number[]): Candle[] {
  return closes.map((c, i) => ({ openTime: new Date(T0 + i * H).toISOString(), open: c, high: c, low: c, close: c }));
}

describe("trendAt", () => {
  const rising = series(Array.from({ length: 300 }, (_, i) => 100 + i));
  const falling = series(Array.from({ length: 300 }, (_, i) => 1000 - i));

  it("steigend bei Schluss > EMA50 > EMA200", () => {
    expect(trendAt(rising, T0 + 300 * H, H)).toBe("steigend");
  });

  it("fallend bei Schluss < EMA50 < EMA200", () => {
    expect(trendAt(falling, T0 + 300 * H, H)).toBe("fallend");
  });

  it("nimmt nur abgeschlossene Kerzen vor dem Zeitpunkt", () => {
    // Letzte Kerze bricht ein, ist aber zum Zeitpunkt noch offen.
    const closes = Array.from({ length: 300 }, (_, i) => 100 + i);
    closes[299] = 1;
    const c = series(closes);
    expect(trendAt(c, T0 + 299 * H + 30 * 60_000, H)).toBe("steigend");
    expect(trendAt(c, T0 + 300 * H, H)).toBe("unklar");
  });

  it("unklar bei zu wenig Kerzen", () => {
    expect(trendAt(series([1, 2, 3]), T0 + 10 * H, H)).toBe("unklar");
  });
});

describe("allowedSide", () => {
  it("nur wenn 1h und 4h gleich", () => {
    expect(allowedSide("steigend", "steigend")).toBe("long");
    expect(allowedSide("fallend", "fallend")).toBe("short");
    expect(allowedSide("steigend", "fallend")).toBeNull();
    expect(allowedSide("unklar", "steigend")).toBeNull();
  });
});

describe("evaluateRuleTrade", () => {
  const base = {
    trade_id: "t1",
    side: "long",
    entry_time: "2026-12-07T10:00:00Z",
    exit_time: "2026-12-07T12:30:00Z",
    stop_loss: "88000",
    net_pnl: "12.5",
  };

  it("Long mit Trend und Stop ist regelkonform", () => {
    const r = evaluateRuleTrade(base, "steigend", "steigend")!;
    expect(r.ruleOk).toBe(true);
    expect(r.minutes).toBe(150);
    expect(r.netPnl).toBe(12.5);
  });

  it("ohne Stop nicht regelkonform", () => {
    expect(evaluateRuleTrade({ ...base, stop_loss: null }, "steigend", "steigend")!.ruleOk).toBe(false);
  });

  it("gegen den Trend nicht regelkonform", () => {
    const r = evaluateRuleTrade({ ...base, side: "short" }, "steigend", "steigend")!;
    expect(r.withTrend).toBe(false);
    expect(r.ruleOk).toBe(false);
  });

  it("unbekannte Richtung wird ignoriert", () => {
    expect(evaluateRuleTrade({ ...base, side: "?" }, "steigend", "steigend")).toBeNull();
  });
});

describe("summarizeRule", () => {
  it("trennt regelkonforme von anderen Trades", () => {
    const a = evaluateRuleTrade(
      { trade_id: "a", side: "long", entry_time: "2026-12-07T10:00:00Z", exit_time: null, stop_loss: 1, net_pnl: 10 },
      "steigend",
      "steigend"
    )!;
    const b = evaluateRuleTrade(
      { trade_id: "b", side: "long", entry_time: "2026-12-07T11:00:00Z", exit_time: null, stop_loss: null, net_pnl: -4 },
      "fallend",
      "fallend"
    )!;
    const s = summarizeRule([a, b]);
    expect(s.total).toBe(2);
    expect(s.ruleOk).toEqual({ count: 1, pnl: 10, wins: 1 });
    expect(s.other).toEqual({ count: 1, pnl: -4, wins: 0 });
  });
});
