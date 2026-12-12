import { describe, expect, it } from "vitest";
import { candleStandText, kiDiffers, kiView, leadStatement, regimeStrength, stimmungText } from "./leitaussage";

describe("leitaussage", () => {
  it("Leitaussage nach erlaubter Seite", () => {
    expect(leadStatement("long")).toEqual({ text: "Long erlaubt", tone: "long" });
    expect(leadStatement("short")).toEqual({ text: "Short erlaubt", tone: "short" });
    expect(leadStatement(null)).toEqual({ text: "Kein Trade – 1H und 4H uneinig", tone: "warn" });
  });

  it("Marktphase als Stärke ohne Richtung", () => {
    expect(regimeStrength("TREND_EXPANSION_BEARISH", 31.4)).toBe("Trend stark (ADX 31)");
    expect(regimeStrength("TREND_FORMING_BULLISH", 22)).toBe("Trend bildet sich (ADX 22)");
    expect(regimeStrength("VOLA_SQUEEZE_RANGING", null)).toBe("seitwärts, Ausbruch möglich");
    expect(regimeStrength(null, 30)).toBe("—");
  });

  it("Stimmung aus den 14 Faktoren", () => {
    expect(stimmungText("BULLISH", false, 41.6).text).toBe("eher steigend (Verlässlichkeit 42/100)");
    expect(stimmungText("BULLISH", true, 20).tone).toBe("neutral");
    expect(stimmungText("BEARISH", false, 60).tone).toBe("down");
    expect(stimmungText("INSUFFICIENT_DATA", false, 0).text).toBe("zu wenig Daten");
  });

  it("KI weicht ab", () => {
    expect(kiDiffers("neutral", null)).toBe(false);
    expect(kiDiffers("neutral", "long")).toBe(true);
    expect(kiDiffers("bullish", "long")).toBe(false);
    expect(kiDiffers("bearish", null)).toBe(true);
    expect(kiDiffers(undefined, "short")).toBe(false);
    expect(kiView("bearish")).toBe("eher Short");
  });

  it("Stand in Schweizer Zeit", () => {
    expect(candleStandText("2026-12-11T22:00:00.000Z")).toBe("Stand: Kerze bis 23:00");
    expect(candleStandText(null)).toBeNull();
  });
});

import { candleCloseFromStamp } from "./leitaussage";

describe("candleCloseFromStamp", () => {
  it("rundet auf das Kerzenraster und addiert ein Intervall", () => {
    expect(candleCloseFromStamp("2026-12-11T21:00:42Z", "1h")).toBe("2026-12-11T22:00:00.000Z");
    expect(candleCloseFromStamp("2026-12-11T17:05:00Z", "4h")).toBe("2026-12-11T20:00:00.000Z");
    expect(candleCloseFromStamp("2026-12-11T00:10:00Z", "1d")).toBe("2026-12-12T00:00:00.000Z");
    expect(candleCloseFromStamp("2026-12-11T00:10:00Z", "1w")).toBeNull();
  });
});
