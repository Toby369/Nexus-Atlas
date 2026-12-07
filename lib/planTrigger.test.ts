import { describe, expect, it } from "vitest";
import { emptyPlan, type DailyPlanData } from "./dailyPlan";
import { evaluateScenario, zurichDayRange, zurichMidnightMs } from "./planOutcome";
import { findPlanTriggers, isPlanQuietHour, zurichDateOf, zurichMidnight } from "../supabase/functions/_shared/planTrigger";

const DAY = "2026-12-04";
const SET_AT = "2026-12-04T06:00:00.000Z";
const { start, end } = zurichDayRange(DAY);

function plan(over: Partial<DailyPlanData["scens"][number]> = {}): DailyPlanData {
  return {
    ...emptyPlan(),
    scens: [{ dir: "long", idea: "Retest 79'600", zone: "", confirm: "", entry: "79600", stop: "79000", target: "81000", invalid: "", setAt: SET_AT, ...over }],
  };
}

function candles(startIso: string, ranges: [number, number][]) {
  const a = Date.parse(startIso);
  return ranges.map(([low, high], i) => ({
    openTime: new Date(a + i * 15 * 60_000).toISOString(),
    open: (low + high) / 2,
    high,
    low,
    close: (low + high) / 2,
  }));
}

describe("findPlanTriggers", () => {
  const cs = candles("2026-12-04T06:00:00.000Z", [
    [79800, 80100],
    [79550, 79900],
    [79700, 80000],
  ]);

  it("meldet die Kerze, in der der Einstieg beruehrt wurde", () => {
    const t = findPlanTriggers(plan().scens, DAY, start, end, cs);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ letter: "A", dir: "long", idea: "Retest 79'600", crv: 2.3, triggeredAt: cs[1].openTime });
    expect(t[0].key).toBe(`plan:${DAY}:A:${SET_AT}`);
  });

  it("stimmt mit der Auswertung (evaluateScenario) ueberein", () => {
    const o = evaluateScenario(plan(), 0, DAY, cs, Date.parse("2026-12-04T07:00:00Z"));
    expect(o.triggeredAt).toBe(findPlanTriggers(plan().scens, DAY, start, end, cs)[0].triggeredAt);
  });

  it("zaehlt erst ab setAt", () => {
    const late = plan({ setAt: "2026-12-04T06:30:00.000Z" });
    expect(findPlanTriggers(late.scens, DAY, start, end, cs)).toHaveLength(0);
  });

  it("ignoriert Ideen unter CRV 1,5 oder ohne Zeitstempel", () => {
    expect(findPlanTriggers(plan({ target: "80200" }).scens, DAY, start, end, cs)).toHaveLength(0);
    expect(findPlanTriggers(plan({ setAt: undefined }).scens, DAY, start, end, cs)).toHaveLength(0);
  });

  it("Short: Hoch erreicht den Einstieg", () => {
    const sc = plan({ dir: "short", entry: "80050", stop: "80600", target: "79000" }).scens;
    expect(findPlanTriggers(sc, DAY, start, end, cs)[0].triggeredAt).toBe(cs[0].openTime);
  });
});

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
