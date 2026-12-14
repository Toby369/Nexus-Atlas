import { describe, expect, it } from "vitest";
import { emptyPlan, type DailyPlanData } from "./dailyPlan";
import { matchTrade, planStats, stampScenarios, type PlanTrade, type ReviewDay } from "./planOutcome";
import type { PlanIdeaRow } from "./planIdeas";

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
        outcomes: [
          {
            ...({} as PlanIdeaRow),
            letter: "A",
            dir: "long",
            state: "target",
            set_at: "2026-12-04T06:00:00Z",
            triggered_at: "2026-12-05T06:00:00Z",
            r: 2.33,
          },
        ],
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
    expect(st.ideas.hitRate).toBe(1);
    expect(st.ideas.sumR).toBe(2.33);
    expect(st.ideas.avgAgeAtTriggerDays).toBe(1);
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
  it("uebernimmt die Kennung, wenn der Browser eine unbekannte schickt", () => {
    const p = plan();
    const id = "11111111-2222-4333-8444-555555555555";
    const prev = { ...p, scens: [{ ...p.scens[0], id }] };
    const next = { ...p, scens: [{ ...p.scens[0], id: "99999999-2222-4333-8444-555555555555", setAt: undefined }] };
    expect(stampScenarios(prev, next, "2026-12-04T10:00:00.000Z").scens[0].id).toBe(id);
    // bekannte Kennung bleibt
    const same = { ...p, scens: [{ ...p.scens[0], id }] };
    expect(stampScenarios(prev, same, "2026-12-04T10:00:00.000Z").scens[0].id).toBe(id);
  });
});
