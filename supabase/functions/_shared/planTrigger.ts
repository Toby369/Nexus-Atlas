// Tagesplan-Pushes: Ruhezeit und Zuercher Zeit (Toby 06.12./07.12.2026).
// Die Ideen selbst wertet seit 13.12.2026 ideaCore.ts aus (ohne Zeitverfall);
// vorher stand hier findPlanTriggers (nur Ideen des heutigen Tages).
//
// Ruhezeit (Toby 07.12.2026): vorlaeufig AUS, Pushes kommen rund um die Uhr.
// Wieder einschalten mit PLAN_QUIET_ENABLED = true, dann 23-4 Uhr: nachts kein
// Push, was nachts geschah, kommt um 4 Uhr (hoechstens PLAN_LATE_HOURS alt).
//
// Reines Modul ohne Imports: laeuft in der Edge Function (Deno) und in Vitest.

export const PLAN_QUIET_ENABLED = false;
export const PLAN_QUIET_FROM_HOUR = 23;
export const PLAN_QUIET_TO_HOUR = 4;
/** Aeltere Ereignisse (z. B. nachts ausgeloest) werden nicht mehr gemeldet. */
export const PLAN_LATE_HOURS = 8;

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
