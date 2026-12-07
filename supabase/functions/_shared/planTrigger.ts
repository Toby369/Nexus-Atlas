// Push "Idee ausgeloest" (Toby 06.12.2026): Beruehrt der Preis den Einstieg
// einer Idee aus dem heutigen Tagesplan, kommt ein Push. Gleiche Regel wie
// die Auswertung in lib/planOutcome.ts (evaluateScenario):
// - nur Ideen "auf dem Plan": Einstieg, Stop, Ziel gesetzt, Stop/Ziel auf der
//   richtigen Seite, CRV >= 1,5, mit Zeitstempel setAt vom Server;
// - gezaehlt ab setAt (spaeter am Tag geaendert = neue Pruefung, neuer Push);
// - ausgeloest = Long: Tief <= Einstieg, Short: Hoch >= Einstieg, in einer
//   abgeschlossenen 15m-Kerze ab setAt und vor Tagesende (Zuercher Zeit).
//
// Ruhezeit (Toby 07.12.2026): vorlaeufig AUS, Pushes kommen rund um die Uhr.
// Wieder einschalten mit PLAN_QUIET_ENABLED = true, dann 23-4 Uhr: nachts kein
// Push, was nachts ausgeloest hat, kommt um 4 Uhr (hoechstens LATE_HOURS alt).
//
// Reines Modul ohne Imports: laeuft in der Edge Function (Deno) und in Vitest.

export const PLAN_MIN_CRV = 1.5;
export const PLAN_QUIET_ENABLED = false;
export const PLAN_QUIET_FROM_HOUR = 23;
export const PLAN_QUIET_TO_HOUR = 4;
/** Aeltere Ausloesungen werden nicht mehr gemeldet. */
export const PLAN_LATE_HOURS = 8;
const LETTERS = "ABCD";

export interface PlanScenarioLite {
  dir?: unknown;
  idea?: unknown;
  entry?: unknown;
  stop?: unknown;
  target?: unknown;
  setAt?: unknown;
}

export interface PlanCandle {
  openTime: string;
  high: number;
  low: number;
}

export interface PlanTrigger {
  /** Schluessel fuer die Dedupe (push_messages.details[0]). */
  key: string;
  letter: string;
  dir: "long" | "short";
  idea: string;
  entry: number;
  stop: number;
  target: number;
  crv: number;
  triggeredAt: string;
}

function parseNum(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const n = parseFloat(v.replace(/'/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function zurichHour(ms: number): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Zurich", hour: "2-digit", hourCycle: "h23" }).format(new Date(ms))
  );
}

/** Datum (YYYY-MM-DD) in Zuercher Zeit. */
export function zurichDateOf(ms: number): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Zurich" }).format(new Date(ms));
}

/** Mitternacht (Zuerich) als UTC-ms, wie lib/planOutcome.ts zurichMidnightMs. */
export function zurichMidnight(dateIso: string): number {
  const utcMidnight = Date.parse(`${dateIso}T00:00:00Z`);
  return utcMidnight - (zurichHour(utcMidnight + 12 * 3_600_000) - 12) * 3_600_000;
}

export function isPlanQuietHour(nowMs: number, enabled = PLAN_QUIET_ENABLED): boolean {
  if (!enabled) return false;
  const h = zurichHour(nowMs);
  return h >= PLAN_QUIET_FROM_HOUR || h < PLAN_QUIET_TO_HOUR;
}

/**
 * Ausgeloeste Ideen des Tages. candles: abgeschlossene 15m-Kerzen, aelteste
 * zuerst. dayStartMs/dayEndMs: Zuercher Tagesgrenzen von dateIso.
 */
export function findPlanTriggers(
  scens: PlanScenarioLite[],
  dateIso: string,
  dayStartMs: number,
  dayEndMs: number,
  candles: PlanCandle[]
): PlanTrigger[] {
  const out: PlanTrigger[] = [];
  scens.slice(0, LETTERS.length).forEach((sc, i) => {
    const dir = sc.dir === "long" || sc.dir === "short" ? sc.dir : null;
    const e = parseNum(sc.entry);
    const s = parseNum(sc.stop);
    const t = parseNum(sc.target);
    const setAtMs = typeof sc.setAt === "string" ? Date.parse(sc.setAt) : NaN;
    if (!dir || e === null || s === null || t === null || !Number.isFinite(setAtMs)) return;
    const sign = dir === "long" ? 1 : -1;
    const risk = (e - s) * sign;
    const reward = (t - e) * sign;
    if (risk <= 0 || reward <= 0 || reward / risk < PLAN_MIN_CRV) return;
    const startMs = Math.max(dayStartMs, setAtMs);
    const hit = candles.find((c) => {
      const open = Date.parse(c.openTime);
      if (open < startMs || open >= dayEndMs) return false;
      return dir === "long" ? c.low <= e : c.high >= e;
    });
    if (!hit) return;
    const letter = LETTERS[i];
    out.push({
      key: `plan:${dateIso}:${letter}:${sc.setAt as string}`,
      letter,
      dir,
      idea: typeof sc.idea === "string" ? sc.idea.trim() : "",
      entry: e,
      stop: s,
      target: t,
      crv: Math.round((reward / risk) * 10) / 10,
      triggeredAt: hit.openTime,
    });
  });
  return out;
}
