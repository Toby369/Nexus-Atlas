import type { RuleCheckResult } from "./ruleCheck";
import type { vetoSummary } from "./veto";

// Kopf-Zeile im Lagebild (Toby 25.10.2026): EIN Satz "was tue ich jetzt?".
// Ohne 4H-Ausbruch der Plan-Satz, sonst der Stand des Regelchecks; ein Veto
// oder eine Warnung wird angehaengt. Farbe: grau warten, gruen Setup steht,
// gelb Setup mit Warnung, rot Veto oder kein Trade.

export type HeadTone = "neutral" | "ok" | "warn" | "stop" | "long" | "short" | "veto";

/**
 * Farbe einer Setup-Aussage (Toby 11.12.2026: "warum ist Short-Setup gruen?"):
 * die Farbe folgt der Richtung, der Zustand steht im Text. Gruen = Long,
 * rot = Short, gelb = Warnung, beobachten oder Veto, grau = warten.
 */
export function setupTone(
  tone: "trade" | "wait" | "watch" | "stop",
  side: "long" | "short" | undefined,
  halfSize = false
): HeadTone {
  if (tone === "stop") return "veto";
  if (tone === "watch") return "warn";
  if (tone === "trade") return halfSize ? "warn" : side === "short" ? "short" : "long";
  return "neutral";
}

/** Veto-Texte bekommen ein Zeichen, damit Gelb nicht wie eine blosse Warnung wirkt. */
export const vetoText = (t: string) => (t.startsWith("⛔") ? t : `⛔ ${t}`);

export function headActionLine(
  check: RuleCheckResult,
  veto: ReturnType<typeof vetoSummary>,
  plan: string | null
): { text: string; tone: HeadTone } {
  const base = check.side === null ? (plan ?? check.verdict.short) : check.verdict.short;
  if (veto.tone === "veto") return { text: `${base} · ${veto.short}`, tone: "stop" };
  if (check.verdict.tone === "trade") {
    return veto.tone === "warnung" ? { text: `${base} · ${veto.short}`, tone: "warn" } : { text: base, tone: "ok" };
  }
  return { text: base, tone: check.side !== null && check.verdict.tone === "stop" ? "stop" : "neutral" };
}

/**
 * Kopf-Zeile aus dem Setup-Rechner (Toby 22.11.2026): gleiche Aussage wie
 * die Setup-Karte im Reiter "Trade", damit oben nie etwas anderes steht.
 * Ohne Idee der Plan-Satz.
 */
export function headFromSetup(
  idea: { side?: "long" | "short"; verdict: { tone: "trade" | "wait" | "watch" | "stop"; short: string }; halfSize: string[] } | undefined,
  plan: string | null
): { text: string; tone: HeadTone } {
  if (!idea) return { text: plan ?? "Keine eigenen Zeichnungen in der Nähe", tone: "neutral" };
  const half = idea.verdict.tone === "trade" && idea.halfSize.length > 0;
  const text = idea.verdict.tone === "stop" ? vetoText(idea.verdict.short) : idea.verdict.short + (half ? " · halbe Grösse" : "");
  return { text, tone: setupTone(idea.verdict.tone, idea.side, half) };
}
