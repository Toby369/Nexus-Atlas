// Tagesplan-Auswertung (Toby 04.12.2026): Nexus prueft jedes Szenario auf dem
// Plan an den Kursen, auch wenn kein Trade gemacht wurde. So zeigt sich, ob
// die Idee gestimmt hat (Ziel vor Stop), unabhaengig von der Umsetzung.
//
// Regeln (bewusst einfach und ehrlich):
// - Bewertet werden nur Szenarien "auf dem Plan" (vollstaendig, CRV >= 1,5).
// - Gezaehlt wird erst ab dem Zeitpunkt, an dem Richtung, Einstieg, Stop und
//   Ziel zuletzt geaendert wurden (setAt, setzt der Server beim Speichern).
//   Wer die Zahlen spaeter am Tag anpasst, startet die Pruefung neu: kein
//   Nachhinein-Plan.
// - Ausgeloest = der Preis beruehrt den Einstieg am Plan-Tag (Zuercher Zeit).
//   Die Bestaetigung (Text) kann Nexus nicht pruefen; ausgewertet wird, was
//   bei einem Einstieg zum geplanten Preis passiert waere.
// - Danach zaehlt, was zuerst kommt: Ziel (Idee gueltig) oder Stop (Idee
//   ungueltig), hoechstens RESOLVE_HOURS lang.
// - Liegen Stop und Ziel in derselben Kerze, ist die Reihenfolge unbekannt
//   ("unklar"); der Server verfeinert solche Kerzen mit 1-Min-Kerzen.

import { SCENARIO_LETTERS, checkScenario, num, type DailyPlanData, type Direction, type Scenario } from "./dailyPlan";
import type { Candle } from "./candles";

/** So lange nach dem Ausloesen wird auf Ziel oder Stop gewartet. */
export const RESOLVE_HOURS = 72;
/** Trade gehoert zum Szenario, wenn sein Einstieg so nah an Zone oder geplantem Einstieg liegt (0,3 %). */
export const TRADE_MATCH_TOLERANCE = 0.003;

export type OutcomeState =
  /** Nicht bewertbar (nicht auf dem Plan, keine Zeit, keine Kerzen). */
  | "unrated"
  /** Tag laeuft, Einstieg noch nicht erreicht. */
  | "waiting"
  /** Tag vorbei, Einstieg nie erreicht. */
  | "untouched"
  /** Tag vorbei, Einstieg nie erreicht, aber das Ziel: Richtung stimmte, Einstieg zu ehrgeizig. */
  | "missed"
  /** Ausgeloest, weder Ziel noch Stop (noch offen). */
  | "open"
  /** Ausgeloest, Ziel vor Stop: Idee gueltig. */
  | "target"
  /** Ausgeloest, Stop vor Ziel: Idee ungueltig. */
  | "stop"
  /** Ziel und Stop in derselben Kerze, Reihenfolge unbekannt. */
  | "ambiguous"
  /** Ausgeloest, nach RESOLVE_HOURS weder Ziel noch Stop. */
  | "expired";

export interface ScenarioOutcome {
  letter: string;
  dir: Direction;
  state: OutcomeState;
  /** Grund bei "unrated". */
  reason?: string;
  startMs?: number;
  triggeredAt?: string;
  resolvedAt?: string;
  /** Ergebnis in R (Risiko-Einheiten): Ziel = +CRV, Stop = -1. */
  r?: number;
  /** Groesste Bewegung zugunsten der Idee nach dem Ausloesen, in R. */
  mfeR?: number;
  /** openTime der Kerze, in der Ziel und Stop beide lagen (zum Verfeinern). */
  ambiguousAt?: string;
}

export const OUTCOME_LABEL: Record<OutcomeState, string> = {
  unrated: "nicht bewertet",
  waiting: "wartet auf Einstieg",
  untouched: "Einstieg nicht erreicht",
  missed: "Ziel ohne Einstieg erreicht",
  open: "ausgelöst, läuft",
  target: "Ziel erreicht",
  stop: "Stop erreicht",
  ambiguous: "unklar (Ziel und Stop in einer Kerze)",
  expired: "ausgelöst, nach 72 h offen",
};

export const OUTCOME_TONE: Record<OutcomeState, "up" | "down" | "accent" | "faint"> = {
  unrated: "faint",
  waiting: "faint",
  untouched: "faint",
  missed: "accent",
  open: "accent",
  target: "up",
  stop: "down",
  ambiguous: "faint",
  expired: "faint",
};

/** Endgueltig entschieden (aendert sich nicht mehr). */
export function isFinal(state: OutcomeState): boolean {
  return state === "target" || state === "stop" || state === "untouched" || state === "missed" || state === "expired";
}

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

/** Dauer einer Kerze aus dem Abstand zur naechsten (Fallback 15 Min). */
function candleMs(candles: Candle[], i: number): number {
  const a = Date.parse(candles[i].openTime);
  const next = candles[i + 1];
  if (next) {
    const d = Date.parse(next.openTime) - a;
    if (d > 0 && d <= 15 * 60_000) return d;
  }
  if (i > 0) {
    const d = a - Date.parse(candles[i - 1].openTime);
    if (d > 0 && d <= 15 * 60_000) return d;
  }
  return 15 * 60_000;
}

/**
 * Wertet ein Szenario an Kerzen aus (aelteste zuerst, nur abgeschlossene).
 * Die Kerzen muessen ab startMs luecklos vorliegen; sonst "unrated".
 */
export function evaluateScenario(
  plan: DailyPlanData,
  index: number,
  dateIso: string,
  candles: Candle[],
  nowMs: number
): ScenarioOutcome {
  const sc: Scenario = plan.scens[index];
  const letter = SCENARIO_LETTERS[index] ?? String(index + 1);
  const base = { letter, dir: sc.dir };
  const check = checkScenario(plan, sc);
  if (!check.ready) return { ...base, state: "unrated", reason: "unvollständig" };
  if (!check.onPlan) return { ...base, state: "unrated", reason: "nicht auf dem Plan (CRV unter 1,5)" };
  const setAtMs = sc.setAt ? Date.parse(sc.setAt) : NaN;
  if (!Number.isFinite(setAtMs)) return { ...base, state: "unrated", reason: "ohne Zeitstempel gespeichert" };

  const day = zurichDayRange(dateIso);
  const startMs = Math.max(day.start, setAtMs);
  if (startMs >= day.end) return { ...base, state: "unrated", reason: "nach Tagesende eingetragen", startMs };

  const e = num(sc.entry)!;
  const s = num(sc.stop)!;
  const t = num(sc.target)!;
  const long = sc.dir === "long";
  const risk = check.risk!;
  const crv = check.crv!;

  // Kerzen muessen spaetestens eine Viertelstunde nach Planzeit beginnen,
  // sonst fehlt ein Stueck: lieber nicht bewerten als falsch bewerten.
  if (candles.length && Date.parse(candles[0].openTime) > startMs + 15 * 60_000) {
    return { ...base, state: "unrated", reason: "keine Kerzen ab Planzeit", startMs };
  }
  const relevant = candles.filter((c) => Date.parse(c.openTime) >= startMs);

  let triggeredAt: string | null = null;
  let triggerMs = 0;
  let targetBeforeEntry = false;
  let mfe = 0;

  for (let i = 0; i < relevant.length; i++) {
    const c = relevant[i];
    const openMs = Date.parse(c.openTime);
    if (triggeredAt === null) {
      if (openMs >= day.end) break;
      const touched = long ? c.low <= e : c.high >= e;
      if (!touched) {
        if (long ? c.high >= t : c.low <= t) targetBeforeEntry = true;
        continue;
      }
      triggeredAt = c.openTime;
      triggerMs = openMs;
      // Ausloese-Kerze: Stop und Ziel koennen schon darin liegen.
      const hitS = long ? c.low <= s : c.high >= s;
      const hitT = long ? c.high >= t : c.low <= t;
      if (hitT) return { ...base, state: "ambiguous", startMs, triggeredAt, ambiguousAt: c.openTime };
      if (hitS) return { ...base, state: "stop", startMs, triggeredAt, resolvedAt: c.openTime, r: -1, mfeR: 0 };
      continue;
    }
    if (openMs >= triggerMs + RESOLVE_HOURS * 3_600_000) {
      return { ...base, state: "expired", startMs, triggeredAt, mfeR: round2(mfe) };
    }
    const hitS = long ? c.low <= s : c.high >= s;
    const hitT = long ? c.high >= t : c.low <= t;
    if (hitS && hitT) return { ...base, state: "ambiguous", startMs, triggeredAt, ambiguousAt: c.openTime, mfeR: round2(mfe) };
    if (hitT) return { ...base, state: "target", startMs, triggeredAt, resolvedAt: c.openTime, r: round2(crv), mfeR: round2(crv) };
    if (hitS) return { ...base, state: "stop", startMs, triggeredAt, resolvedAt: c.openTime, r: -1, mfeR: round2(mfe) };
    mfe = Math.max(mfe, ((long ? c.high - e : e - c.low) / risk));
  }

  const last = relevant[relevant.length - 1];
  const coveredUntil = last ? Date.parse(last.openTime) + candleMs(relevant, relevant.length - 1) : startMs;
  if (triggeredAt !== null) {
    const expired = coveredUntil >= triggerMs + RESOLVE_HOURS * 3_600_000;
    return { ...base, state: expired ? "expired" : "open", startMs, triggeredAt, mfeR: round2(mfe) };
  }
  // Nicht ausgeloest: erst nach Tagesende (und mit Kerzen bis dahin) endgueltig.
  if (nowMs < day.end) return { ...base, state: "waiting", startMs };
  if (coveredUntil < day.end) return { ...base, state: "unrated", reason: "Kerzen fehlen", startMs };
  return { ...base, state: targetBeforeEntry ? "missed" : "untouched", startMs };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function evaluatePlan(plan: DailyPlanData, dateIso: string, candles: Candle[], nowMs: number): ScenarioOutcome[] {
  return plan.scens.map((_, i) => evaluateScenario(plan, i, dateIso, candles, nowMs));
}

/**
 * Ersetzt die Kerzen, in denen Ziel und Stop zugleich lagen, durch feinere
 * Kerzen (1 Min), sofern vorhanden. Danach evaluatePlan erneut aufrufen.
 */
export function refineCandles(candles: Candle[], fine: Candle[], ambiguousAt: string[]): Candle[] {
  if (!ambiguousAt.length || !fine.length) return candles;
  const set = new Set(ambiguousAt.map((t) => Date.parse(t)));
  const out: Candle[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const a = Date.parse(c.openTime);
    if (!set.has(a)) {
      out.push(c);
      continue;
    }
    const b = a + candleMs(candles, i);
    const inner = fine.filter((f) => {
      const m = Date.parse(f.openTime);
      return m >= a && m < b;
    });
    // Nur ersetzen, wenn die feinen Kerzen das ganze Intervall abdecken.
    if (inner.length >= Math.round((b - a) / 60_000)) out.push(...inner);
    else out.push(c);
  }
  return out;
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
  outcomes: ScenarioOutcome[];
  trades: (PlanTrade & { match: TradeMatch })[];
}

export interface PlanStats {
  days: number;
  daysWithPlan: number;
  keptYes: number;
  keptNo: number;
  /** Szenarien auf dem Plan. */
  ideas: number;
  triggered: number;
  target: number;
  stop: number;
  missed: number;
  untouched: number;
  /** Ziel / (Ziel + Stop), null ohne entschiedene Idee. */
  hitRate: number | null;
  /** Summe R der entschiedenen Ideen (Ziel +CRV, Stop -1). */
  sumR: number;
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
    ideas: 0,
    triggered: 0,
    target: 0,
    stop: 0,
    missed: 0,
    untouched: 0,
    hitRate: null,
    sumR: 0,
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
    for (const o of d.outcomes) {
      if (o.state === "unrated") continue;
      st.ideas++;
      if (o.triggeredAt) st.triggered++;
      if (o.state === "target") st.target++;
      if (o.state === "stop") st.stop++;
      if (o.state === "missed") st.missed++;
      if (o.state === "untouched") st.untouched++;
      if (o.r !== undefined) st.sumR += o.r;
    }
    for (const t of d.trades) {
      if (!isBtc(t.symbol)) continue;
      const bucket = !d.plan ? st.tradesNoPlan : t.match.kind === "plan" ? st.tradesOnPlan : st.tradesOffPlan;
      bucket.count++;
      bucket.pnl += t.net_pnl ?? 0;
    }
  }
  st.sumR = round2(st.sumR);
  st.hitRate = st.target + st.stop > 0 ? st.target / (st.target + st.stop) : null;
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
export function stampScenarios(prev: DailyPlanData | null, next: DailyPlanData, nowIso: string): DailyPlanData {
  const key = (sc: Scenario) => LEVEL_KEYS.map((k) => (k === "dir" ? sc.dir : String(num(sc[k])))).join("|");
  const pool = (prev?.scens ?? []).filter((sc) => typeof sc.setAt === "string").map((sc) => ({ key: key(sc), setAt: sc.setAt! }));
  return {
    ...next,
    scens: next.scens.map((sc) => {
      const k = key(sc);
      const i = pool.findIndex((p) => p.key === k);
      const setAt = i >= 0 ? pool.splice(i, 1)[0].setAt : nowIso;
      return { ...sc, setAt };
    }),
  };
}
