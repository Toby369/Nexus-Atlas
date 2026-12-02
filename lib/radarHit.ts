import { isQuietHour } from "./setupPush";
import { MAX_POINTS, type SetupIdea } from "./setupEngine";

// Radar-Signal am Level (Toby 02.12.2026, docs/research/RADAR-NEXUS-PLAN_2026-12-01.md,
// Phase 2 und 3). Ein Momentum-Radar-Punkt aus AutarkTrade (Tabelle radar_signals)
// zaehlt als "am Level", wenn der Setup-Rechner (lib/setupEngine.ts), mit dem Preis
// des Signals gerechnet, fuer die Seite des Signals eine Idee AM Cluster hat
// (Kurs im Cluster oder hoechstens 0,3 % daneben). Die Seite passt dann zur Rolle
// des Clusters (Long an Unterstuetzung, Short am Widerstand).
// Push nur fuer 1h und 4h, nicht in der Ruhezeit, nicht doppelt (6 h je Seite und Cluster).
// Der Radar ist ein Ausloeser, kein Beleg: die Bewertung des Rechners bleibt unveraendert.

export const RADAR_PUSH_KIND = "radar";
export const RADAR_PUSH_TFS: ReadonlySet<string> = new Set(["1h", "4h"]);
export const RADAR_PUSH_LOCK_HOURS = 6;
/** Aeltere Signale (z. B. Nachpruefung nach einem Ausfall) melden nichts mehr: der Radar sagt WANN. */
export const RADAR_PUSH_MAX_AGE_MIN = 30;

export interface RadarSignal {
  id: number;
  symbol: string;
  tf: string;
  seite: "long" | "short";
  stark: boolean;
  divergenz: boolean;
  w: number | null;
  preis: number | null;
  sent_at: string | null;
  received_at: string;
}

export interface RadarLevelHit {
  hit: true;
  lo: number;
  hi: number;
  levels: string[];
  score: number;
  max: number;
  against: string[];
  vetos: string[];
  verdict: string;
}

export type RadarPushSkip = "zeitebene" | "ruhezeit" | "zu_spaet" | "gesperrt";

const fmt = (n: number) => Math.round(n).toLocaleString("de-CH");
const sideWord = (s: "long" | "short") => (s === "long" ? "Long" : "Short");

/** Idee der Signalseite am Cluster, sonst null. */
export function matchRadarHit(signal: Pick<RadarSignal, "seite">, ideas: SetupIdea[]): SetupIdea | null {
  return ideas.find((i) => i.side === signal.seite && i.atCluster) ?? null;
}

export function radarLevelHit(idea: SetupIdea): RadarLevelHit {
  return {
    hit: true,
    lo: idea.cluster.lo,
    hi: idea.cluster.hi,
    levels: idea.cluster.levels.map((l) => l.name),
    score: idea.score,
    max: MAX_POINTS,
    against: idea.against,
    vetos: idea.vetos,
    verdict: idea.verdict.short,
  };
}

export interface RadarPushMessage {
  title: string;
  body: string;
  explanation: string;
  side: "long" | "short";
  lo: number;
  hi: number;
}

export function radarPushMessage(signal: RadarSignal, idea: SetupIdea): RadarPushMessage {
  const { lo, hi } = idea.cluster;
  const range = lo === hi ? fmt(lo) : `${fmt(lo)}–${fmt(hi)}`;
  const word = sideWord(signal.seite);
  const size = signal.stark ? "gross" : "klein";
  const title = `Radar ${word} ${signal.tf} (${size}) · ${range}`;
  const levels = idea.cluster.levels.map((l) => l.name).join(", ");
  const body = [
    signal.preis !== null ? `Kurs ${fmt(signal.preis)}` : null,
    signal.divergenz ? "mit Divergenz" : null,
    `${idea.score}/${MAX_POINTS} Belege`,
    idea.against.length > 0 ? `Gegenwind: ${idea.against.join(", ")}` : "kein Gegenwind",
    idea.vetos.length > 0 ? `Veto: ${idea.vetos.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const explanation = [
    `Der Momentum Radar zeigt auf ${signal.tf} einen ${size}en ${word}-Punkt, und der Kurs liegt an deinem Cluster ${range} (${levels}).`,
    `Das ist ein Hinweis auf den Zeitpunkt (WANN), der Ort (WO) ist dein Cluster.`,
    `Setup-Rechner: ${idea.verdict.short}.`,
    idea.against.length > 0 ? `Dagegen: ${idea.against.join("; ")}.` : null,
    idea.vetos.length > 0 ? `Vetos: ${idea.vetos.join("; ")}.` : null,
    "Einstieg und Stop gehören an das Level, nicht an den Radar. Mit deinem Chart abgleichen.",
  ]
    .filter(Boolean)
    .join(" ");
  return { title, body, explanation, side: signal.seite, lo, hi };
}

/** Seite und Bereich aus einem frueheren Radar-Push-Titel ("Radar Long 1h (gross) · 58'960–59'531"). */
export function parseRadarTitle(title: string): { side: "long" | "short"; lo: number; hi: number } | null {
  const m = title.match(/^Radar (Long|Short) \S+ \((?:gross|klein)\) · ([\d'’]+)(?:–([\d'’]+))?/);
  if (!m) return null;
  const num = (s: string) => Number(s.replace(/['’]/g, ""));
  const lo = num(m[2]);
  return { side: m[1] === "Long" ? "long" : "short", lo, hi: m[3] ? num(m[3]) : lo };
}

/** Gleiche Seite und ueberlappender Bereich (0,3 % Spiel) = schon gemeldet. */
export function radarAlreadyPushed(msg: Pick<RadarPushMessage, "side" | "lo" | "hi">, recentTitles: string[]): boolean {
  return recentTitles.some((title) => {
    const p = parseRadarTitle(title);
    if (!p || p.side !== msg.side) return false;
    const tol = 0.003;
    return p.lo <= msg.hi * (1 + tol) && msg.lo <= p.hi * (1 + tol);
  });
}

/** Zeitebene, Alter und Ruhezeit; die Sperre (6 h) prueft die Route gegen push_messages. */
export function radarPushSkip(signal: Pick<RadarSignal, "tf" | "sent_at" | "received_at">, nowMs: number): RadarPushSkip | null {
  if (!RADAR_PUSH_TFS.has(signal.tf)) return "zeitebene";
  const at = Date.parse(signal.sent_at ?? signal.received_at);
  if (Number.isFinite(at) && nowMs - at > RADAR_PUSH_MAX_AGE_MIN * 60_000) return "zu_spaet";
  if (isQuietHour(nowMs)) return "ruhezeit";
  return null;
}
