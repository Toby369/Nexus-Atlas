import { describe, expect, it } from "vitest";
import { emptyPlan, type DailyPlanData } from "./dailyPlan";
import { distancePct, ideasFromPlan, planIdeaSync, type PlanIdeaRow } from "./planIdeas";

const ID = "11111111-2222-4333-8444-555555555555";
const SET_AT = "2026-12-13T06:00:00.000Z";
const NOW = "2026-12-13T10:00:00.000Z";

function plan(over: Partial<DailyPlanData["scens"][number]> = {}): DailyPlanData {
  return {
    ...emptyPlan(),
    scens: [
      { id: ID, dir: "long", idea: "Retest", zone: "", confirm: "", entry: "79600", stop: "79000", target: "81000", invalid: "", invalidAt: "79300", invalidTf: "4h", setAt: SET_AT, ...over },
    ],
  };
}

function row(over: Partial<PlanIdeaRow> = {}): PlanIdeaRow {
  return {
    id: ID,
    plan_date: "2026-12-13",
    letter: "A",
    dir: "long",
    idea: "Retest",
    zone_lo: null,
    zone_hi: null,
    entry: 79600,
    stop: 79000,
    target: 81000,
    invalid_at: 79300,
    invalid_tf: "4h",
    set_at: SET_AT,
    state: "waiting",
    evaluated_until: SET_AT,
    triggered_at: null,
    resolved_at: null,
    r: null,
    mfe_r: null,
    ...over,
  };
}

describe("ideasFromPlan", () => {
  it("nimmt nur Ideen auf dem Plan", () => {
    expect(ideasFromPlan("2026-12-13", plan())).toHaveLength(1);
    expect(ideasFromPlan("2026-12-13", plan({ target: "79800" }))).toHaveLength(0); // CRV < 1,5
    expect(ideasFromPlan("2026-12-13", plan({ setAt: undefined }))).toHaveLength(0);
  });
});

describe("planIdeaSync", () => {
  const ideas = (p: DailyPlanData) => ideasFromPlan("2026-12-13", p);
  it("legt neue Ideen an", () => {
    const s = planIdeaSync([], ideas(plan()), NOW);
    expect(s.inserts).toHaveLength(1);
    expect(s.inserts[0]).toMatchObject({ id: ID, state: "waiting", evaluated_until: SET_AT, invalid_at: 79300 });
  });
  it("aendert nichts ohne Aenderung", () => {
    expect(planIdeaSync([row()], ideas(plan()), NOW)).toEqual({ inserts: [], updates: [] });
  });
  it("neue Zahlen: Auswertung neu", () => {
    const s = planIdeaSync([row({ state: "open", triggered_at: SET_AT })], ideas(plan({ setAt: NOW })), NOW);
    expect(s.updates[0].patch).toMatchObject({ state: "waiting", triggered_at: null, evaluated_until: NOW });
  });
  it("nur Beschreibung geaendert: nachfuehren, Stand bleibt", () => {
    const s = planIdeaSync([row({ state: "open" })], ideas(plan({ idea: "neu" })), NOW);
    expect(s.updates[0].patch).toMatchObject({ idea: "neu" });
    expect(s.updates[0].patch.state).toBeUndefined();
  });
  it("aus dem Plan genommen: wartende gestrichen, ausgeloeste bleiben", () => {
    expect(planIdeaSync([row()], [], NOW).updates[0].patch).toMatchObject({ state: "cancelled" });
    expect(planIdeaSync([row({ state: "open" })], [], NOW).updates).toEqual([]);
  });
  it("gestrichene Idee lebt beim Speichern nicht wieder auf", () => {
    expect(planIdeaSync([row({ state: "cancelled" })], ideas(plan()), NOW)).toEqual({ inserts: [], updates: [] });
  });
});

describe("distancePct", () => {
  it("Abstand vom Kurs zum Einstieg", () => {
    expect(distancePct(79600, 80000)).toBeCloseTo(-0.5);
    expect(distancePct(79600, null)).toBeNull();
  });
});
