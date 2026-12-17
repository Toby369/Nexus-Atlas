// Tagesplan-Auswertung (Toby 04.12.2026, umgebaut 13.12.2026).
//
// Seit 13.12.2026 leben Ideen ohne Zeitverfall in plan_ideas und werden von
// der Edge Function send-state-change-push an den Kursen ausgewertet
// (supabase/functions/_shared/ideaCore.ts, lib/planIdeas.ts). Vorher galt
// eine Idee nur bis Mitternacht ihres Tages. Hier bleiben die Zeit-Helfer,
// die Zuordnung der Trades zum Plan, die Statistik und die Zeitstempel.

import { SCENARIO_LETTERS, checkScenario, num, type DailyPlanData, type Scenario } from "./dailyPlan";
import { ideaStats, type IdeaStats, type PlanIdeaRow } from "./planIdeas";

/** Trade gehoert zum Szenario, wenn sein Einstieg so nah an Zone oder geplantem Einstieg liegt (0,3 %). */
export const TRADE_MATCH_TOLERANCE = 0.003;

/** Mitternacht (Europe/Zurich) des Tages als UTC-Millisekunden. */
export function zurichMidnightMs(dateIso: string): number {
  const utcMidnight = Date.parse(`${dateIso}T00:00:00Z`);
  // Versatz von Zuerich zu UTC an diesem Tag (1 oder 2 Stunden), ueber 12:00 UTC bestimmt.
  const noon = new Date(utcMidnight + 12 * 3_600_000);
  const zurichHour = Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Zurich", hour: "2-digit", hourCycle: "h23" }).format(noon)
  );
  return utcMidnight - (zurichHour - 12) * 3_600_000;
}

export function zurichDate(ms: number): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Zurich" }).format(new Date(ms));
}

export function addDays(dateIso: string, days: number): string {
  const d = new Date(Date.parse(`${dateIso}T12:00:00Z`) + days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

/** Zuercher Tag [start, ende) in UTC-Millisekunden. */
export function zurichDayRange(dateIso: string): { start: number; end: number } {
  return { start: zurichMidnightMs(dateIso), end: zurichMidnightMs(addDays(dateIso, 1)) };
}

// ---------------------------------------------------------------- Trades

export interface PlanTrade {
  trade_id: string;
  symbol: string | null;
  side: "long" | "short" | null;
  status: "open" | "closed";
  entry_price: number | null;
  exit_price: number | null;
  entry_time: string | null;
  exit_time: string | null;
  net_pnl: number | null;
}

export type TradeMatch =
  | { kind: "plan"; letter: string }
  | { kind: "before"; letter: string }
  | { kind: "off" };

export function isBtc(symbol: string | null): boolean {
  return /^BTC/i.test(symbol ?? "");
}

/**
 * Gehoert ein Trade zum Plan? Gleiche Richtung, Szenario auf dem Plan und
 * Einstieg in der Zone des Szenarios (oder nahe am geplanten Einstieg),
 * jeweils +-0,3 %. Ein passender Trade vor dem Festlegen des Szenarios zaehlt
 * als "vor dem Plan".
 */
export function matchTrade(plan: DailyPlanData | null, trade: PlanTrade): TradeMatch {
  if (!plan || !isBtc(trade.symbol) || trade.entry_price === null || !trade.side) return { kind: "off" };
  const p = trade.entry_price;
  const tMs = trade.entry_time ? Date.parse(trade.entry_time) : NaN;
  let before: string | null = null;
  for (let i = 0; i < plan.scens.length; i++) {
    const sc = plan.scens[i];
    if (sc.dir !== trade.side) continue;
    const c = checkScenario(plan, sc);
    if (!c.onPlan) continue;
    const e = num(sc.entry)!;
    const nearEntry = Math.abs(p - e) / e <= TRADE_MATCH_TOLERANCE;
    const inZone = c.zone ? p >= c.zone.lo * (1 - TRADE_MATCH_TOLERANCE) && p <= c.zone.hi * (1 + TRADE_MATCH_TOLERANCE) : false;
    if (!nearEntry && !inZone) continue;
    const setMs = sc.setAt ? Date.parse(sc.setAt) : NaN;
    if (Number.isFinite(setMs) && Number.isFinite(tMs) && tMs < setMs) {
      before ??= SCENARIO_LETTERS[i];
      continue;
    }
    return { kind: "plan", letter: SCENARIO_LETTERS[i] };
  }
  return before ? { kind: "before", letter: before } : { kind: "off" };
}

// ---------------------------------------------------------------- Statistik

export interface ReviewDay {
  date: string;
  plan: DailyPlanData | null;
  /** Ideen dieses Plan-Tages aus plan_ideas (mit Stand der Auswertung). */
  outcomes: PlanIdeaRow[];
  trades: (PlanTrade & { match: TradeMatch })[];
}

export interface PlanStats {
  days: number;
  daysWithPlan: number;
  keptYes: number;
  keptNo: number;
  ideas: IdeaStats;
  tradesOnPlan: { count: number; pnl: number };
  tradesOffPlan: { count: number; pnl: number };
  tradesNoPlan: { count: number; pnl: number };
}

export function planStats(days: ReviewDay[]): PlanStats {
  const st: PlanStats = {
    days: days.length,
    daysWithPlan: 0,
    keptYes: 0,
    keptNo: 0,
    ideas: ideaStats(days.flatMap((d) => d.outcomes)),
    tradesOnPlan: { count: 0, pnl: 0 },
    tradesOffPlan: { count: 0, pnl: 0 },
    tradesNoPlan: { count: 0, pnl: 0 },
  };
  for (const d of days) {
    if (d.plan) {
      st.daysWithPlan++;
      if (d.plan.kept === "ja") st.keptYes++;
      if (d.plan.kept === "nein") st.keptNo++;
    }
    for (const t of d.trades) {
      if (!isBtc(t.symbol)) continue;
      const bucket = !d.plan ? st.tradesNoPlan : t.match.kind === "plan" ? st.tradesOnPlan : st.tradesOffPlan;
      bucket.count++;
      bucket.pnl += t.net_pnl ?? 0;
    }
  }
  return st;
}

// ---------------------------------------------------------------- Zeitstempel

const LEVEL_KEYS = ["dir", "entry", "stop", "target"] as const;

/**
 * Setzt setAt je Szenario: Gab es im gespeicherten Plan schon ein Szenario
 * mit gleicher Richtung, Einstieg, Stop und Ziel, bleibt dessen Zeitstempel
 * (auch wenn es durch Loeschen eines anderen die Stelle gewechselt hat);
 * sonst gilt jetzt. Der Zeitstempel des Browsers zaehlt nie.
 */
export function stampScenarios(
  prev: DailyPlanData | null,
  next: DailyPlanData,
  nowIso: string,
  /** Kennungen, die wirklich gespeichert waren (nicht erst beim Lesen ergaenzt). */
  storedIds?: Set<string>
): DailyPlanData {
  const key = (sc: Scenario) => LEVEL_KEYS.map((k) => (k === "dir" ? sc.dir : String(num(sc[k])))).join("|");
  const pool = (prev?.scens ?? [])
    .filter((sc) => typeof sc.setAt === "string")
    .map((sc) => ({ key: key(sc), setAt: sc.setAt!, id: sc.id }));
  // Kennung (Ideen ohne Zeitverfall): Kennt der gespeicherte Plan die Kennung
  // nicht (z. B. alte Seite ohne Kennungen), uebernimmt das Szenario die des
  // passenden gespeicherten Szenarios. So entsteht keine doppelte Idee.
  const prevIds = new Set((prev?.scens ?? []).map((sc) => sc.id));
  const nextIds = new Set(next.scens.map((sc) => sc.id));
  return {
    ...next,
    scens: next.scens.map((sc) => {
      const k = key(sc);
      const i = pool.findIndex((p) => p.key === k);
      if (i < 0) return { ...sc, setAt: nowIso };
      const hit = pool.splice(i, 1)[0];
      const stored = !!hit.id && (storedIds ? storedIds.has(hit.id) : true);
      const id = !prevIds.has(sc.id) && stored && !nextIds.has(hit.id) ? hit.id : sc.id;
      return { ...sc, id, setAt: hit.setAt };
    }),
  };
}
