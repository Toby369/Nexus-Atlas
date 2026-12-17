import { describe, expect, it } from "vitest";
import { zurichMidnightMs } from "./planOutcome";
import { isPlanQuietHour, zurichDateOf, zurichMidnight } from "../supabase/functions/_shared/planTrigger";

describe("isPlanQuietHour", () => {
  it("vorlaeufig aus: nie Ruhezeit", () => {
    expect(isPlanQuietHour(Date.parse("2026-12-04T22:30:00Z"))).toBe(false); // 23:30
    expect(isPlanQuietHour(Date.parse("2026-12-04T01:00:00Z"))).toBe(false); // 02:00
  });

  it("eingeschaltet: 23-4 Uhr Schweizer Zeit", () => {
    expect(isPlanQuietHour(Date.parse("2026-12-04T22:30:00Z"), true)).toBe(true); // 23:30
    expect(isPlanQuietHour(Date.parse("2026-12-04T02:59:00Z"), true)).toBe(true); // 03:59
    expect(isPlanQuietHour(Date.parse("2026-12-04T03:00:00Z"), true)).toBe(false); // 04:00
    expect(isPlanQuietHour(Date.parse("2026-12-04T21:59:00Z"), true)).toBe(false); // 22:59
  });
});

describe("Zuercher Datum", () => {
  it("gleich wie lib/planOutcome", () => {
    for (const d of ["2026-03-29", "2026-07-01", "2026-10-25", "2026-12-04"]) expect(zurichMidnight(d)).toBe(zurichMidnightMs(d));
    expect(zurichDateOf(Date.parse("2026-12-04T23:30:00Z"))).toBe("2026-12-05");
  });
});
