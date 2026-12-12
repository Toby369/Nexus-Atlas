import { describe, it, expect } from "vitest";
import { classifyMtfDot, buildMtfDots, MTF_TIMEFRAMES, type MtfDotStatus } from "./mtfSignal";
import type { MarketFeaturesMtfRow } from "./types";

const ONE_HOUR_MS = 60 * 60 * 1000;
// Richtung seit 11.12.2026 aus Schluss/EMA50/EMA200 (Trend-Regel).
const UP = { close_price: 110, ema_50: 105, ema_200: 100 };
const DOWN = { close_price: 90, ema_50: 95, ema_200: 100 };
const FLAT = { close_price: 102, ema_50: 105, ema_200: 100 };

// candle_open_time liegt bei einer echten, gerade abgeschlossenen 1H-Kerze
// ca. eine Stunde in der Vergangenheit (Schlusszeit ≈ jetzt) -- open_time =
// jetzt waere eine noch gar nicht geschlossene Kerze und wuerde von
// isFreshCandle() als "Schlusszeit in der Zukunft" verworfen.
function row(overrides: Partial<MarketFeaturesMtfRow> = {}): MarketFeaturesMtfRow {
  return {
    interval: "1h",
    candle_open_time: new Date(Date.now() - ONE_HOUR_MS).toISOString(),
    ...UP,
    adx_14: 30,
    ...overrides,
  };
}

describe("classifyMtfDot", () => {
  it("meldet bullish_confirmed bei steigendem Trend und ADX >= 25", () => {
    const dot = classifyMtfDot("1H", row({ ...UP, adx_14: 30 }));
    expect(dot.status).toBe("bullish_confirmed");
  });

  it("meldet bullish_forming bei steigendem Trend und ADX < 25", () => {
    const dot = classifyMtfDot("1H", row({ ...UP, adx_14: 22 }));
    expect(dot.status).toBe("bullish_forming");
  });

  it("meldet bearish_confirmed bei fallendem Trend und ADX >= 25", () => {
    const dot = classifyMtfDot("1H", row({ ...DOWN, adx_14: 40 }));
    expect(dot.status).toBe("bearish_confirmed");
  });

  it("meldet bearish_forming bei fallendem Trend und ADX < 25", () => {
    const dot = classifyMtfDot("1H", row({ ...DOWN, adx_14: 18 }));
    expect(dot.status).toBe("bearish_forming");
  });

  it("meldet neutral bei Kurs zwischen den EMAs, unabhängig vom ADX", () => {
    const dot = classifyMtfDot("1H", row({ ...FLAT, adx_14: 40 }));
    expect(dot.status).toBe("neutral");
  });

  it("adx == 25 zählt bereits als bestätigt (>=)", () => {
    const dot = classifyMtfDot("1H", row({ ...UP, adx_14: 25 }));
    expect(dot.status).toBe("bullish_confirmed");
  });

  it("fehlender ADX-Wert bei klarem Trend zählt als forming, nicht als Fehler", () => {
    const dot = classifyMtfDot("1H", row({ ...UP, adx_14: null }));
    expect(dot.status).toBe("bullish_forming");
  });

  it("Schluss über EMA50, aber EMA50 unter EMA200 ist unklar", () => {
    const dot = classifyMtfDot("1H", row({ close_price: 99, ema_50: 98, ema_200: 100 }));
    expect(dot.status).toBe("neutral");
    expect(dot.detail).toContain("unklar");
  });

  it("Zahlen als Text (Supabase numeric) werden gelesen", () => {
    const dot = classifyMtfDot(
      "1H",
      row({ close_price: "90" as unknown as number, ema_50: "95" as unknown as number, ema_200: "100" as unknown as number })
    );
    expect(dot.status).toBe("bearish_confirmed");
    expect(dot.detail).toBe("1H: fallend (ADX 30)");
  });

  it("meldet no_data, wenn keine Zeile vorliegt", () => {
    const dot = classifyMtfDot("1W", null);
    expect(dot.status).toBe("no_data");
  });

  it("meldet no_data, wenn die Kerze zu alt ist (stale)", () => {
    const staleTime = new Date(Date.now() - 10 * 60 * 60 * 1000).toISOString(); // 10h alt
    const dot = classifyMtfDot("1H", row({ interval: "1h", candle_open_time: staleTime }));
    expect(dot.status).toBe("no_data");
  });

  it("akzeptiert eine frische Kerze knapp innerhalb der Toleranz (1H, < 2x Intervall)", () => {
    const freshTime = new Date(Date.now() - 90 * 60 * 1000).toISOString(); // 1.5h alt
    const dot = classifyMtfDot("1H", row({ interval: "1h", candle_open_time: freshTime, ...UP, adx_14: 30 }));
    expect(dot.status).toBe("bullish_confirmed");
  });
});

describe("buildMtfDots", () => {
  it("liefert genau 5 Punkte in der Reihenfolge 15M/1H/4H/1D/1W", () => {
    const dots = buildMtfDots({});
    expect(dots.map((d) => d.timeframe)).toEqual(["15M", "1H", "4H", "1D", "1W"]);
  });

  it("1W wird seit 02.10.2026 wie jeder andere Zeitrahmen anhand der uebergebenen Zeile klassifiziert", () => {
    // candle_open_time 8 Tage in der Vergangenheit -> Schlusszeit (open + 7
    // Tage) liegt 1 Tag zurueck, innerhalb der 1W-Frische-Toleranz.
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    const dots = buildMtfDots({
      "1w": row({ interval: "1w", candle_open_time: eightDaysAgo, ...UP, adx_14: 30 }),
    });
    const w = dots.find((d) => d.timeframe === "1W");
    expect(w?.status).toBe("bullish_confirmed");
  });

  it("übernimmt fehlende Zeitrahmen als no_data statt zu werfen", () => {
    const dots = buildMtfDots({ "1h": row({ interval: "1h", ...DOWN, adx_14: 30 }) });
    const statuses: Record<string, MtfDotStatus> = Object.fromEntries(dots.map((d) => [d.timeframe, d.status]));
    expect(statuses["15M"]).toBe("no_data");
    expect(statuses["1H"]).toBe("bearish_confirmed");
    expect(statuses["4H"]).toBe("no_data");
    expect(statuses["1D"]).toBe("no_data");
    expect(statuses["1W"]).toBe("no_data");
  });

  it("MTF_TIMEFRAMES deckt genau die fuenf von collect-candles gepflegten Intervalle ab", () => {
    expect(MTF_TIMEFRAMES.map((t) => t.interval)).toEqual(["15m", "1h", "4h", "1d", "1w"]);
  });
});
