// Ideen ohne Zeitverfall (Toby 13.12.2026). Eine Idee aus dem Tagesplan lebt
// in plan_ideas weiter, bis sie verpasst, ungueltig, gestrichen oder nach dem
// Einstieg durch Ziel/Stop entschieden ist. Die Auswertung an den Kursen macht
// die Edge Function send-state-change-push (supabase/functions/_shared/
// ideaCore.ts), alle 15 Minuten; hier stehen die Teile fuer App und API.

import { SCENARIO_LETTERS, checkScenario, num, type DailyPlanData, type InvalidTf } from "./dailyPlan";
import type { IdeaState } from "../supabase/functions/_shared/ideaCore";

export type { IdeaState };
export { ageDays, ageText, crvOf } from "../supabase/functions/_shared/ideaCore";

export interface PlanIdeaRow {
  id: string;
  plan_date: string;
  letter: string;
  dir: "long" | "short";
  idea: string;
  zone_lo: number | null;
  zone_hi: number | null;
  entry: number;
  stop: number;
  target: number;
  invalid_at: number | null;
  invalid_tf: InvalidTf;
  set_at: string;
  state: IdeaState;
  evaluated_until: string;
  triggered_at: string | null;
  resolved_at: string | null;
  r: number | null;
  mfe_r: number | null;
}

export const PLAN_IDEA_SELECT =
  "id, plan_date, letter, dir, idea, zone_lo, zone_hi, entry, stop, target, invalid_at, invalid_tf, set_at, state, evaluated_until, triggered_at, resolved_at, r, mfe_r";

export const IDEA_LABEL: Record<IdeaState, string> = {
  waiting: "wartet auf Einstieg",
  open: "ausgelöst, läuft",
  target: "Ziel erreicht",
  stop: "Stop erreicht",
  missed: "verpasst (Ziel vor Einstieg)",
  invalid: "ungültig",
  ambiguous: "unklar (Ziel und Stop in einer Kerze)",
  cancelled: "gestrichen",
};

export const IDEA_TONE: Record<IdeaState, "up" | "down" | "accent" | "warn" | "faint"> = {
  waiting: "faint",
  open: "accent",
  target: "up",
  stop: "down",
  missed: "warn",
  invalid: "warn",
  ambiguous: "faint",
  cancelled: "faint",
};

export function isActiveIdea(state: IdeaState): boolean {
  return state === "waiting" || state === "open";
}

/** Zahlen aus der Datenbank (numeric kommt als String) in Zahlen wandeln. */
export function parseIdeaRow(r: Record<string, unknown>): PlanIdeaRow {
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    id: String(r.id),
    plan_date: String(r.plan_date),
    letter: String(r.letter ?? ""),
    dir: r.dir === "short" ? "short" : "long",
    idea: String(r.idea ?? ""),
    zone_lo: n(r.zone_lo),
    zone_hi: n(r.zone_hi),
    entry: Number(r.entry),
    stop: Number(r.stop),
    target: Number(r.target),
    invalid_at: n(r.invalid_at),
    invalid_tf: (r.invalid_tf as InvalidTf) ?? "4h",
    set_at: String(r.set_at),
    state: r.state as IdeaState,
    evaluated_until: String(r.evaluated_until),
    triggered_at: (r.triggered_at as string | null) ?? null,
    resolved_at: (r.resolved_at as string | null) ?? null,
    r: n(r.r),
    mfe_r: n(r.mfe_r),
  };
}

/** Die Felder einer Idee aus dem Plan (nur Ideen auf dem Plan: vollstaendig, CRV >= 1,5). */
export interface IdeaFromPlan {
  id: string;
  plan_date: string;
  letter: string;
  dir: "long" | "short";
  idea: string;
  zone_lo: number | null;
  zone_hi: number | null;
  entry: number;
  stop: number;
  target: number;
  invalid_at: number | null;
  invalid_tf: InvalidTf;
  set_at: string;
}

export function ideasFromPlan(date: string, plan: DailyPlanData): IdeaFromPlan[] {
  const out: IdeaFromPlan[] = [];
  plan.scens.forEach((sc, i) => {
    if (!sc.id || !sc.setAt) return;
    const c = checkScenario(plan, sc);
    if (!c.onPlan) return;
    out.push({
      id: sc.id,
      plan_date: date,
      letter: SCENARIO_LETTERS[i] ?? String(i + 1),
      dir: sc.dir,
      idea: (sc.idea ?? "").slice(0, 500),
      zone_lo: c.zone?.lo ?? null,
      zone_hi: c.zone?.hi ?? null,
      entry: num(sc.entry)!,
      stop: num(sc.stop)!,
      target: num(sc.target)!,
      invalid_at: num(sc.invalidAt),
      invalid_tf: sc.invalidTf ?? "4h",
      set_at: sc.setAt,
    });
  });
  return out;
}

/** Felder, mit denen die Auswertung neu beginnt (Einstieg, Stop oder Ziel geaendert). */
export function resetFields(setAt: string) {
  return {
    state: "waiting" as IdeaState,
    evaluated_until: setAt,
    last_close: null,
    triggered_at: null,
    resolved_at: null,
    r: null,
    mfe_r: null,
  };
}

export interface IdeaSyncPlan {
  inserts: Record<string, unknown>[];
  updates: { id: string; patch: Record<string, unknown> }[];
}

/**
 * Was beim Speichern eines Tagesplans in plan_ideas passiert:
 * - neue Idee auf dem Plan: anlegen, "wartet auf Einstieg" ab setAt;
 * - Einstieg, Stop oder Ziel geaendert (neues setAt): Auswertung neu ab setAt;
 * - sonst nur Beschreibung, Zone und Ungueltig-Marke nachfuehren;
 * - Idee nicht mehr auf dem Plan (geloescht oder unvollstaendig) und noch
 *   wartend: gestrichen. Ausgeloeste oder entschiedene Ideen bleiben.
 */
export function planIdeaSync(existing: PlanIdeaRow[], ideas: IdeaFromPlan[], nowIso: string): IdeaSyncPlan {
  const byId = new Map(existing.map((r) => [r.id, r]));
  const seen = new Set<string>();
  const inserts: Record<string, unknown>[] = [];
  const updates: IdeaSyncPlan["updates"] = [];
  for (const idea of ideas) {
    seen.add(idea.id);
    const row = byId.get(idea.id);
    if (!row) {
      inserts.push({ ...idea, ...resetFields(idea.set_at), updated_at: nowIso });
      continue;
    }
    if (Date.parse(row.set_at) !== Date.parse(idea.set_at)) {
      updates.push({ id: idea.id, patch: { ...idea, ...resetFields(idea.set_at), updated_at: nowIso } });
      continue;
    }
    const descriptive = {
      letter: idea.letter,
      idea: idea.idea,
      zone_lo: idea.zone_lo,
      zone_hi: idea.zone_hi,
      invalid_at: idea.invalid_at,
      invalid_tf: idea.invalid_tf,
    };
    const changed = (Object.keys(descriptive) as (keyof typeof descriptive)[]).some((k) => row[k] !== descriptive[k]);
    if (changed) updates.push({ id: idea.id, patch: { ...descriptive, updated_at: nowIso } });
  }
  for (const row of existing) {
    if (!seen.has(row.id) && row.state === "waiting") {
      updates.push({ id: row.id, patch: { state: "cancelled", resolved_at: nowIso, updated_at: nowIso } });
    }
  }
  return { inserts, updates };
}

/** Abstand vom Kurs zum Einstieg in % (positiv = Einstieg ueber dem Kurs). */
export function distancePct(entry: number, price: number | null): number | null {
  if (price === null || !Number.isFinite(price) || price <= 0) return null;
  return ((entry - price) / price) * 100;
}

export interface IdeaStats {
  ideas: number;
  triggered: number;
  target: number;
  stop: number;
  missed: number;
  invalid: number;
  cancelled: number;
  waiting: number;
  hitRate: number | null;
  sumR: number;
  /** Mittleres Alter beim Einstieg in Tagen (ab setAt), null ohne Einstieg. */
  avgAgeAtTriggerDays: number | null;
}

export function ideaStats(rows: PlanIdeaRow[]): IdeaStats {
  const st: IdeaStats = {
    ideas: rows.length,
    triggered: 0,
    target: 0,
    stop: 0,
    missed: 0,
    invalid: 0,
    cancelled: 0,
    waiting: 0,
    hitRate: null,
    sumR: 0,
    avgAgeAtTriggerDays: null,
  };
  let ageSum = 0;
  for (const r of rows) {
    if (r.triggered_at) {
      st.triggered++;
      ageSum += (Date.parse(r.triggered_at) - Date.parse(r.set_at)) / 86_400_000;
    }
    if (r.state === "target") st.target++;
    if (r.state === "stop") st.stop++;
    if (r.state === "missed") st.missed++;
    if (r.state === "invalid") st.invalid++;
    if (r.state === "cancelled") st.cancelled++;
    if (r.state === "waiting") st.waiting++;
    if (r.r !== null && (r.state === "target" || r.state === "stop")) st.sumR += r.r;
  }
  st.sumR = Math.round(st.sumR * 100) / 100;
  st.hitRate = st.target + st.stop > 0 ? st.target / (st.target + st.stop) : null;
  st.avgAgeAtTriggerDays = st.triggered ? Math.round((ageSum / st.triggered) * 10) / 10 : null;
  return st;
}
