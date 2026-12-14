// Ideen ohne Zeitverfall (Toby 13.12.2026): Eine Idee aus dem Tagesplan lebt
// ueber den Tag hinaus, bis sie durch den Markt oder durch Toby endet:
// - "verpasst": Ziel vor dem Einstieg erreicht;
// - "ungueltig": optionale Ungueltig-Marke, Kerzenschluss (1h/4h/1d) jenseits
//   des Preises, solange der Einstieg noch nicht kam;
// - "gestrichen": von Toby (setzt die App, nicht dieses Modul);
// - nach dem Einstieg Ziel oder Stop, ohne Zeitgrenze.
// Es gibt bewusst keinen Zeitverfall ("ein zeitverfall moechte ich nicht").
//
// Ausgewertet wird schrittweise an abgeschlossenen 15m-Kerzen ab
// evaluated_until (Edge Function send-state-change-push, alle 15 Min). Der
// Zustand steht in plan_ideas; dieses Modul rechnet nur den naechsten Zustand.
//
// Einstieg beruehrt = die Kerze enthaelt den Einstieg (Tief <= Einstieg <=
// Hoch) oder der Kurs ist darueber gesprungen (Schluss davor und Schluss
// danach auf verschiedenen Seiten). So zaehlt auch ein Ausbruchs-Einstieg
// ueber dem Kurs erst, wenn der Kurs ihn wirklich erreicht.
//
// Reines Modul ohne Imports: laeuft in der Edge Function (Deno) und in Vitest.

export type IdeaState = "waiting" | "open" | "target" | "stop" | "missed" | "invalid" | "ambiguous" | "cancelled";
export type InvalidTf = "1h" | "4h" | "1d";

export const ACTIVE_IDEA_STATES: IdeaState[] = ["waiting", "open"];
export const INVALID_TFS: InvalidTf[] = ["1h", "4h", "1d"];
const TF_MS: Record<InvalidTf, number> = { "1h": 3_600_000, "4h": 4 * 3_600_000, "1d": 24 * 3_600_000 };
const STEP_MS = 15 * 60_000;
/** Fehlen Kerzen, wartet die Auswertung; erst nach so langer Zeit wird die Luecke uebersprungen. */
export const GAP_SKIP_MS = 24 * 3_600_000;

export interface IdeaLevels {
  dir: "long" | "short";
  entry: number;
  stop: number;
  target: number;
  invalidAt: number | null;
  invalidTf: InvalidTf;
}

export interface IdeaProgress {
  state: IdeaState;
  /** Bis hier (ms, Ende der letzten ausgewerteten Kerze) ist gerechnet. */
  evaluatedUntil: number;
  /** Letzter Schluss vor evaluatedUntil (fuer Spruenge ueber den Einstieg). */
  lastClose: number | null;
  triggeredAt: string | null;
  resolvedAt: string | null;
  r: number | null;
  mfeR: number | null;
}

export interface IdeaCandle {
  openTime: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface IdeaTransition {
  from: IdeaState;
  to: IdeaState;
  /** openTime der Kerze, in der es geschah. */
  at: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function crvOf(l: IdeaLevels): number | null {
  const d = l.dir === "long" ? 1 : -1;
  const risk = (l.entry - l.stop) * d;
  const reward = (l.target - l.entry) * d;
  return risk > 0 && reward > 0 ? reward / risk : null;
}

/** Schliesst diese 15m-Kerze eine Kerze des Zeitrahmens ab (UTC-ausgerichtet wie Binance)? */
export function closesTf(openTimeMs: number, tf: InvalidTf, stepMs = STEP_MS): boolean {
  return (openTimeMs + stepMs) % TF_MS[tf] === 0;
}

/** Liegt der Schluss jenseits der Ungueltig-Marke (Long: darunter, Short: darueber)? */
export function beyondInvalid(dir: "long" | "short", close: number, invalidAt: number): boolean {
  return dir === "long" ? close < invalidAt : close > invalidAt;
}

/**
 * Rechnet eine Idee an Kerzen weiter (aelteste zuerst; nur abgeschlossene).
 * Kerzen vor evaluatedUntil werden uebersprungen. Bei einer Luecke wird
 * angehalten, ausser sie liegt laenger als GAP_SKIP_MS zurueck.
 */
export function stepIdea(
  levels: IdeaLevels,
  progress: IdeaProgress,
  candles: IdeaCandle[],
  nowMs: number,
  stepMs = STEP_MS
): { progress: IdeaProgress; transitions: IdeaTransition[] } {
  const p: IdeaProgress = { ...progress };
  const transitions: IdeaTransition[] = [];
  if (p.state !== "waiting" && p.state !== "open") return { progress: p, transitions };
  const long = levels.dir === "long";
  const { entry: e, stop: s, target: t } = levels;
  const risk = Math.abs(e - s);
  const crv = crvOf(levels);
  if (crv === null || risk <= 0) return { progress: p, transitions };
  let mfe = p.mfeR ?? 0;

  const move = (to: IdeaState, at: string) => {
    transitions.push({ from: p.state, to, at });
    p.state = to;
  };

  for (const c of candles) {
    const openMs = Date.parse(c.openTime);
    if (openMs + stepMs <= p.evaluatedUntil) continue;
    if (openMs + stepMs > nowMs) break;
    if (openMs < p.evaluatedUntil) continue; // ueberlappt den Start: erst die naechste ganze Kerze zaehlt
    if (openMs > p.evaluatedUntil + stepMs && p.evaluatedUntil + GAP_SKIP_MS > nowMs) break; // Luecke
    if (openMs > p.evaluatedUntil) p.lastClose = null; // nach einer Luecke kein Sprung-Vergleich

    const hitS = long ? c.low <= s : c.high >= s;
    const hitT = long ? c.high >= t : c.low <= t;

    if (p.state === "waiting") {
      const inside = c.low <= e && c.high >= e;
      const jumped = p.lastClose !== null && (p.lastClose - e) * (c.close - e) < 0;
      if (inside || jumped) {
        p.triggeredAt = c.openTime;
        move("open", c.openTime);
        // Ausloese-Kerze: Kam der Kurs von der Ziel-Seite (Ruecksetzer), kann
        // das Ziel vor dem Einstieg gelegen haben, der Stop nur danach. Kam er
        // von der Stop-Seite (Ausbruch), ist es umgekehrt. Unbekannte
        // Reihenfolge = "unklar" (wird mit 1m-Kerzen nachgerechnet).
        const fromTargetSide = long ? c.open >= e : c.open <= e;
        const unclear = fromTargetSide ? hitT : hitS;
        if (unclear) {
          move("ambiguous", c.openTime);
          p.resolvedAt = c.openTime;
        } else if (hitS) {
          move("stop", c.openTime);
          p.resolvedAt = c.openTime;
          p.r = -1;
          mfe = 0;
        } else if (hitT) {
          move("target", c.openTime);
          p.resolvedAt = c.openTime;
          p.r = round2(crv);
          mfe = crv;
        }
      } else if (hitT) {
        move("missed", c.openTime);
        p.resolvedAt = c.openTime;
      } else if (levels.invalidAt !== null && closesTf(openMs, levels.invalidTf, stepMs) && beyondInvalid(levels.dir, c.close, levels.invalidAt)) {
        move("invalid", c.openTime);
        p.resolvedAt = c.openTime;
      }
    } else {
      if (hitS && hitT) {
        move("ambiguous", c.openTime);
        p.resolvedAt = c.openTime;
      } else if (hitT) {
        move("target", c.openTime);
        p.resolvedAt = c.openTime;
        p.r = round2(crv);
        mfe = crv;
      } else if (hitS) {
        move("stop", c.openTime);
        p.resolvedAt = c.openTime;
        p.r = -1;
      } else {
        mfe = Math.max(mfe, (long ? c.high - e : e - c.low) / risk);
      }
    }
    p.evaluatedUntil = openMs + stepMs;
    p.lastClose = c.close;
    if (p.state !== "waiting" && p.state !== "open") break;
  }
  p.mfeR = p.state === "waiting" ? null : round2(mfe);
  return { progress: p, transitions };
}

/**
 * Wie stepIdea, aber eine "unklar"-Kerze (Ziel und Stop bzw. Einstieg und Ziel
 * in derselben 15m-Kerze) wird mit 1m-Kerzen nachgerechnet, wenn alle 15 da
 * sind. fine = die 1m-Kerzen dieser Viertelstunde.
 */
export function stepIdeaRefined(
  levels: IdeaLevels,
  progress: IdeaProgress,
  candles: IdeaCandle[],
  nowMs: number,
  fine: IdeaCandle[]
): { progress: IdeaProgress; transitions: IdeaTransition[] } {
  const first = stepIdea(levels, progress, candles, nowMs);
  if (first.progress.state !== "ambiguous" || !first.progress.resolvedAt) return first;
  const at = Date.parse(first.progress.resolvedAt);
  const inWindow = fine.filter((c) => {
    const m = Date.parse(c.openTime);
    return m >= at && m < at + STEP_MS;
  });
  if (inWindow.length < STEP_MS / 60_000) return first;
  const pre = stepIdea(levels, progress, candles.filter((c) => Date.parse(c.openTime) < at), nowMs);
  if (pre.progress.state !== "waiting" && pre.progress.state !== "open") return first;
  const mid = stepIdea(levels, { ...pre.progress, evaluatedUntil: at }, inWindow, at + STEP_MS, 60_000);
  if (mid.progress.state === "ambiguous") return first;
  const rest = stepIdea(levels, { ...mid.progress, evaluatedUntil: at + STEP_MS }, candles, nowMs);
  return { progress: rest.progress, transitions: [...pre.transitions, ...mid.transitions, ...rest.transitions] };
}

/** Alter in ganzen Tagen (fuer Anzeige und Push). */
export function ageDays(fromIso: string, toMs: number): number {
  return Math.max(0, Math.floor((toMs - Date.parse(fromIso)) / 86_400_000));
}

export function ageText(days: number): string {
  if (days <= 0) return "von heute";
  if (days === 1) return "1 Tag alt";
  return `${days} Tage alt`;
}
