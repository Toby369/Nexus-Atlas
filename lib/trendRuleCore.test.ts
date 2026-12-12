import { describe, expect, it } from "vitest";
import { trendRuleChange, type FeatureEmaRow } from "../supabase/functions/_shared/trendRuleCore";

const UP = { close_price: 110, ema_50: 105, ema_200: 100 };
const DOWN = { close_price: 90, ema_50: 95, ema_200: 100 };
const FLAT = { close_price: 102, ema_50: 105, ema_200: 100 };
const r = (iso: string, v: typeof UP): FeatureEmaRow => ({ candle_open_time: iso, ...v });

describe("trendRuleChange", () => {
  const h4 = [r("2026-12-11T12:00:00Z", UP), r("2026-12-11T16:00:00Z", UP)];

  it("meldet den Wechsel von kein Trade zu Long", () => {
    const c = trendRuleChange([r("2026-12-11T21:00:00Z", UP), r("2026-12-11T20:00:00Z", FLAT)], h4);
    expect(c).toMatchObject({ before: null, after: "long", closeIso: "2026-12-11T22:00:00.000Z" });
    expect(c?.key).toBe("trend_rule:2026-12-11T22:00:00.000Z");
  });

  it("kein Wechsel, kein Push", () => {
    expect(trendRuleChange([r("2026-12-11T21:00:00Z", UP), r("2026-12-11T20:00:00Z", UP)], h4)).toBeNull();
  });

  it("nimmt je Zeitpunkt die damals geschlossene 4h-Kerze", () => {
    // 1h 19:00 schliesst 20:00 -> 4h 16:00 (schliesst 20:00) zaehlt erst ab dann
    const h4b = [r("2026-12-11T12:00:00Z", DOWN), r("2026-12-11T16:00:00Z", UP)];
    const c = trendRuleChange([r("2026-12-11T19:00:00Z", UP), r("2026-12-11T18:00:00Z", UP)], h4b);
    expect(c).toMatchObject({ before: null, after: "long", trend4h: "steigend" });
  });

  it("Lücke in den 1h-Kerzen: nichts melden", () => {
    expect(trendRuleChange([r("2026-12-11T21:00:00Z", UP), r("2026-12-11T18:00:00Z", FLAT)], h4)).toBeNull();
  });

  it("Long zu Short über fallende Kerzen", () => {
    const h4d = [r("2026-12-11T12:00:00Z", UP), r("2026-12-11T16:00:00Z", DOWN)];
    const c = trendRuleChange([r("2026-12-11T19:00:00Z", DOWN), r("2026-12-11T18:00:00Z", UP)], h4d);
    expect(c).toMatchObject({ before: "long", after: "short" });
  });
});
