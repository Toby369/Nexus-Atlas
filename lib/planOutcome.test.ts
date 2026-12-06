import { describe, expect, it } from "vitest";
import { emptyPlan, type DailyPlanData } from "./dailyPlan";
import type { Candle } from "./candles";
import {
  evaluateScenario,
  matchTrade,
  planStats,
  refineCandles,
  stampScenarios,
  zurichMidnightMs,
  type PlanTrade,
  type ReviewDay,
} from "./planOutcome";

const DAY = "2026-12-04";
// 04.12.2026: Winterzeit, Zuerich = UTC+1. Plan um 07:00 Zuerich = 06:00 UTC.
const SET_AT = "2026-12-04T06:00:00.000Z";

function plan(overrides: Partial<DailyPlanData["scens"][number]> = {}): DailyPlanData {
  return {
    ...emptyPlan(),
    zones: [
      { role: "sell", lo: "81000", hi: "81300", note: "" },
      { role: "buy", lo: "79200", hi: "79600", note: "" },
    ],
    scens: [
      { dir: "long", zone: "1", confirm: "", entry: "79600", stop: "79000", target: "81000", invalid: "", setAt: SET_AT, ...overrides },
    ],
  };
}

/** 15m-Kerzen ab Zeitpunkt, je [low, high]. */
function candles(startIso: string, ranges: [number, number][], stepMin = 15): Candle[] {
  const a = Date.parse(startIso);
  return ranges.map(([low, high], i) => ({
    openTime: new Date(a + i * stepMin * 60_000).toISOString(),
    open: (low + high) / 2,
    high,
    low,
    close: (low + high) / 2,
  }));
}

const LATE = Date.parse("2026-12-08T00:00:00Z");

describe("zurichMidnightMs", () => {
  it("Winter- und Sommerzeit", () => {
    expect(new Date(zurichMidnightMs("2026-12-04")).toISOString()).toBe("2026-12-03T23:00:00.000Z");
    expect(new Date(zurichMidnightMs("2026-07-01")).toISOString()).toBe("2026-06-30T22:00:00.000Z");
  });
});

describe("evaluateScenario", () => {
  it("Ziel vor Stop: Idee gueltig, R = CRV", () => {
    const cs = candles("2026-12-04T06:00:00Z", [
      [80000, 80400],
      [79500, 80100], // Einstieg 79'600 beruehrt
      [79700, 80500],
      [80400, 81050], // Ziel 81'000
    ]);
    const o = evaluateScenario(plan(), 0, DAY, cs, LATE);
    expect(o.state).toBe("target");
    expect(o.triggeredAt).toBe("2026-12-04T06:15:00.000Z");
    expect(o.r).toBeCloseTo(1400 / 600, 2);
  });

  it("Stop vor Ziel: Idee ungueltig", () => {
    const cs = candles("2026-12-04T06:00:00Z", [
      [79500, 80100],
      [79300, 79800],
      [78900, 79400], // Stop 79'000
      [80000, 81100],
    ]);
    const o = evaluateScenario(plan(), 0, DAY, cs, LATE);
    expect(o.state).toBe("stop");
    expect(o.r).toBe(-1);
  });

  it("Kerzen vor dem Festlegen zaehlen nicht", () => {
    const cs = candles("2026-12-04T05:00:00Z", [
      [79400, 79800], // 05:00 UTC, vor setAt: Beruehrung zaehlt nicht
      [79700, 80000],
      [79700, 80000],
      [79700, 80000],
      [80000, 80400], // ab 06:00
    ]);
    const o = evaluateScenario(plan(), 0, DAY, cs, Date.parse("2026-12-04T07:15:00Z"));
    expect(o.state).toBe("waiting");
  });

  it("Tag vorbei ohne Einstieg: untouched, mit Ziel vorher: missed", () => {
    const quiet = candles("2026-12-04T06:00:00Z", Array.from({ length: 70 }, () => [79800, 80200] as [number, number]));
    expect(evaluateScenario(plan(), 0, DAY, quiet, LATE).state).toBe("untouched");
    const ran = candles("2026-12-04T06:00:00Z", [[80500, 81100], ...Array.from({ length: 70 }, () => [79800, 80200] as [number, number])]);
    expect(evaluateScenario(plan(), 0, DAY, ran, LATE).state).toBe("missed");
  });

  it("Einstieg nach Tagesende zaehlt nicht", () => {
    const cs = candles("2026-12-04T06:00:00Z", [
      ...Array.from({ length: 68 }, () => [79800, 80200] as [number, number]), // bis 23:00 UTC = 00:00 Zuerich
      [79400, 79800],
    ]);
    expect(evaluateScenario(plan(), 0, DAY, cs, LATE).state).toBe("untouched");
  });

  it("Ziel und Stop in einer Kerze: unklar, mit 1m-Kerzen verfeinert", () => {
    const cs = candles("2026-12-04T06:00:00Z", [
      [79500, 80100],
      [78900, 81100],
    ]);
    const o = evaluateScenario(plan(), 0, DAY, cs, LATE);
    expect(o.state).toBe("ambiguous");
    expect(o.ambiguousAt).toBe("2026-12-04T06:15:00.000Z");
    const fine = candles(
      "2026-12-04T06:15:00Z",
      [[80000, 81100], ...Array.from({ length: 14 }, () => [78900, 80000] as [number, number])],
      1
    );
    const refined = refineCandles(cs, fine, [o.ambiguousAt!]);
    expect(evaluateScenario(plan(), 0, DAY, refined, LATE).state).toBe("target");
  });

  it("ausgeloest und offen, nach 72 h abgelaufen", () => {
    const cs = candles("2026-12-04T06:00:00Z", [[79500, 80100], [79700, 80300]]);
    const o = evaluateScenario(plan(), 0, DAY, cs, Date.parse("2026-12-04T06:30:00Z"));
    expect(o.state).toBe("open");
    expect(o.mfeR).toBeCloseTo(700 / 600, 2);
    const long = candles("2026-12-04T06:00:00Z", [
      [79500, 80100],
      ...Array.from({ length: 4 * 73 }, () => [79700, 80300] as [number, number]),
    ]);
    expect(evaluateScenario(plan(), 0, DAY, long, LATE).state).toBe("expired");
  });

  it("Short spiegelbildlich", () => {
    const p = plan({ dir: "short", zone: "0", entry: "81000", stop: "81500", target: "79700" });
    const cs = candles("2026-12-04T06:00:00Z", [[80600, 81050], [80000, 80800], [79600, 80100]]);
    expect(evaluateScenario(p, 0, DAY, cs, LATE).state).toBe("target");
  });

  it("nicht auf dem Plan, ohne Zeitstempel, nach Tagesende festgelegt", () => {
    expect(evaluateScenario(plan({ target: "79900" }), 0, DAY, [], LATE).reason).toMatch(/nicht auf dem Plan/);
    expect(evaluateScenario(plan({ setAt: undefined }), 0, DAY, [], LATE).reason).toMatch(/Zeitstempel/);
    expect(evaluateScenario(plan({ setAt: "2026-12-05T08:00:00Z" }), 0, DAY, [], LATE).reason).toMatch(/Tagesende/);
  });

  it("Luecke in den Kerzen ab Planzeit: nicht bewertet", () => {
    const cs = candles("2026-12-04T09:00:00Z", [[79500, 80100]]);
    expect(evaluateScenario(plan(), 0, DAY, cs, LATE).state).toBe("unrated");
  });
});

describe("matchTrade", () => {
  const trade = (o: Partial<PlanTrade>): PlanTrade => ({
    trade_id: "1",
    symbol: "BTCUSDT",
    side: "long",
    status: "closed",
    entry_price: 79550,
    exit_price: 80500,
    entry_time: "2026-12-04T09:00:00Z",
    exit_time: "2026-12-04T12:00:00Z",
    net_pnl: 50,
    ...o,
  });

  it("in der Zone, gleiche Richtung, nach dem Plan", () => {
    expect(matchTrade(plan(), trade({}))).toEqual({ kind: "plan", letter: "A" });
  });
  it("falsche Richtung, andere Zone, anderer Coin", () => {
    expect(matchTrade(plan(), trade({ side: "short" })).kind).toBe("off");
    expect(matchTrade(plan(), trade({ entry_price: 80300 })).kind).toBe("off");
    expect(matchTrade(plan(), trade({ symbol: "ETHUSDT" })).kind).toBe("off");
  });
  it("vor dem Festlegen des Szenarios", () => {
    expect(matchTrade(plan(), trade({ entry_time: "2026-12-04T05:00:00Z" }))).toEqual({ kind: "before", letter: "A" });
  });
});

describe("stampScenarios", () => {
  it("behaelt den alten Zeitstempel bei gleichen Zahlen, sonst jetzt", () => {
    const prev = plan();
    const now = "2026-12-04T10:00:00.000Z";
    const sameButText = { ...prev, scens: [{ ...prev.scens[0], confirm: "neu", entry: "79'600", setAt: "gefaelscht" }] };
    expect(stampScenarios(prev, sameButText, now).scens[0].setAt).toBe(SET_AT);
    const moved = { ...prev, scens: [{ ...prev.scens[0], stop: "78900" }] };
    expect(stampScenarios(prev, moved, now).scens[0].setAt).toBe(now);
    expect(stampScenarios(null, prev, now).scens[0].setAt).toBe(now);
  });
});

describe("planStats", () => {
  it("zaehlt Ideen und Trades getrennt", () => {
    const p = plan();
    const days: ReviewDay[] = [
      {
        date: DAY,
        plan: { ...p, kept: "ja" },
        outcomes: [{ letter: "A", dir: "long", state: "target", triggeredAt: "x", r: 2.33 }],
        trades: [
          { ...({} as PlanTrade), symbol: "BTCUSDT", net_pnl: 40, match: { kind: "plan", letter: "A" } },
          { ...({} as PlanTrade), symbol: "BTCUSDT", net_pnl: -20, match: { kind: "off" } },
        ],
      },
      {
        date: "2026-12-03",
        plan: null,
        outcomes: [],
        trades: [{ ...({} as PlanTrade), symbol: "BTCUSDT", net_pnl: -10, match: { kind: "off" } }],
      },
    ];
    const st = planStats(days);
    expect(st.daysWithPlan).toBe(1);
    expect(st.hitRate).toBe(1);
    expect(st.sumR).toBe(2.33);
    expect(st.tradesOnPlan).toEqual({ count: 1, pnl: 40 });
    expect(st.tradesOffPlan).toEqual({ count: 1, pnl: -20 });
    expect(st.tradesNoPlan).toEqual({ count: 1, pnl: -10 });
  });
});

describe("stampScenarios nach Loeschen", () => {
  it("findet ein Szenario auch an neuer Stelle", () => {
    const p = plan();
    const b = { dir: "short" as const, zone: "0", confirm: "", entry: "81000", stop: "81500", target: "79700", invalid: "", setAt: "2026-12-04T07:00:00.000Z" };
    const prev = { ...p, scens: [p.scens[0], b] };
    const next = { ...p, scens: [{ ...b, setAt: undefined }] };
    expect(stampScenarios(prev, next, "2026-12-04T10:00:00.000Z").scens[0].setAt).toBe("2026-12-04T07:00:00.000Z");
  });
});
