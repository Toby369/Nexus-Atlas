// Leitaussage der Hintergrund-Kachel (Toby 11.12.2026: "möglichst klar und
// einheitlich"). Eine Aussage oben = die Trend-Regel; alles andere ist
// Begruendung darunter:
//   - Marktphase nur noch als Staerke (keine eigene Richtung),
//   - 14 Faktoren nur noch als kleine "Stimmung",
//   - KI nur als Kommentar, mit Hinweis, wenn sie es anders sieht.
// Sprache einheitlich: steigend/fallend/unklar beim Trend, Long/Short/kein
// Trade bei der Handlung. Farben: gruen Long, rot Short, gelb kein Trade.

import type { MarketRegime } from "./types";
import type { Side } from "./trendRule";

export type LeadTone = "long" | "short" | "warn" | "neutral";

export function leadStatement(allowed: Side | null): { text: string; tone: LeadTone } {
  if (allowed === "long") return { text: "Long erlaubt", tone: "long" };
  if (allowed === "short") return { text: "Short erlaubt", tone: "short" };
  return { text: "Kein Trade – 1H und 4H uneinig", tone: "warn" };
}

export const LEAD_TONE_CLASS: Record<LeadTone, string> = {
  long: "text-up",
  short: "text-down",
  warn: "text-warn",
  neutral: "text-text-muted",
};

/** Marktphase als Staerke, ohne Richtung. */
export function regimeStrength(regime: MarketRegime | null, adx: number | null): string {
  const adxText = adx !== null && Number.isFinite(adx) ? ` (ADX ${Math.round(adx)})` : "";
  switch (regime) {
    case "TREND_EXPANSION_BULLISH":
    case "TREND_EXPANSION_BEARISH":
      return `Trend stark${adxText}`;
    case "TREND_FORMING_BULLISH":
    case "TREND_FORMING_BEARISH":
      return `Trend bildet sich${adxText}`;
    case "VOLA_SQUEEZE_RANGING":
      return `seitwärts, Ausbruch möglich${adxText}`;
    case "HIGH_VOLA_REVERSION":
      return `sehr unruhig${adxText}`;
    case "UNRESOLVED_NEUTRAL":
      return `kein klarer Trend${adxText}`;
    default:
      return "—";
  }
}

/** 14-Faktoren-Engine als kleine Stimmung (steigend/fallend/unklar). */
export function stimmungText(
  overallState: string,
  suppressed: boolean,
  confidence: number
): { text: string; tone: "up" | "down" | "neutral" } {
  const conf = `Verlässlichkeit ${Math.round(confidence)}/100`;
  if (!suppressed && overallState === "BULLISH") return { text: `eher steigend (${conf})`, tone: "up" };
  if (!suppressed && overallState === "BEARISH") return { text: `eher fallend (${conf})`, tone: "down" };
  if (overallState === "INSUFFICIENT_DATA") return { text: "zu wenig Daten", tone: "neutral" };
  return { text: `unklar (${conf})`, tone: "neutral" };
}

type Bias = "bullish" | "bearish" | "neutral" | string | null | undefined;

/** KI-Richtung in derselben Sprache wie die Leitaussage. */
export function kiView(bias: Bias): string {
  if (bias === "bullish") return "eher Long";
  if (bias === "bearish") return "eher Short";
  return "kein Trade / abwarten";
}

/** Weicht die KI von der Leitaussage ab? Ohne KI-Fazit: nein. */
export function kiDiffers(bias: Bias, allowed: Side | null): boolean {
  if (!bias) return false;
  const ki: Side | null = bias === "bullish" ? "long" : bias === "bearish" ? "short" : null;
  return ki !== allowed;
}

/** "Kerze bis 05:00" (Schweizer Zeit) aus dem Kerzenschluss. */
export function candleStandText(closeIso: string | null | undefined): string | null {
  if (!closeIso) return null;
  const ms = Date.parse(closeIso);
  if (!Number.isFinite(ms)) return null;
  const hhmm = new Intl.DateTimeFormat("de-CH", {
    timeZone: "Europe/Zurich",
    hour: "2-digit",
    minute: "2-digit",
  }).format(ms);
  return `Stand: Kerze bis ${hhmm}`;
}

const INTERVAL_MS: Record<string, number> = {
  "15m": 15 * 60_000,
  "1h": 3_600_000,
  "4h": 4 * 3_600_000,
  "1d": 24 * 3_600_000,
};

/**
 * Kerzenschluss aus einem Zeitstempel innerhalb der Kerze (z. B. Kerzen-
 * beginn plus Rechenverzug in market_state_matrix). Kerzen liegen im UTC-
 * Raster (Binance). 1W und unbekannte Intervalle: null.
 */
export function candleCloseFromStamp(iso: string | null | undefined, interval: string): string | null {
  const step = INTERVAL_MS[interval];
  if (!iso || !step) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(Math.floor(ms / step) * step + step).toISOString();
}
