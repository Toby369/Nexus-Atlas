// Bitcoin Power Law (Modell nach Giovanni Santostasi).
//
// Fair Value = 1,0117e-17 × t^5,82, t = Tage seit dem Genesis-Block
// (3.1.2009). Auf einem Log-Log-Chart ist das eine Gerade. Reine Rechnung,
// keine Daten, kein Supabase -- darf auch aus Client-Komponenten importiert
// werden.
//
// Zonen und Sparplan-Faktoren wie im abgestimmten Artefakt (Nov. 2026):
// Boden 0,42× (tiefster Zyklus-Tiefpunkt bisher: Nov. 2022), "ueberhitzt" ab 2×.

export const POWER_LAW_GENESIS_MS = Date.UTC(2009, 0, 3);
export const POWER_LAW_A = 1.0117e-17;
export const POWER_LAW_EXPONENT = 5.82;
export const POWER_LAW_SUPPORT_MULT = 0.42;
export const POWER_LAW_OVERHEATED_MULT = 2;

const DAY_MS = 86_400_000;

export type PowerLawZoneKey = "sehr-guenstig" | "guenstig" | "fair" | "erhoeht" | "ueberhitzt";

export interface PowerLawZone {
  key: PowerLawZoneKey;
  label: string;
  /** Untergrenze Preis/Fair Value (inklusiv). */
  lo: number;
  /** Obergrenze Preis/Fair Value (exklusiv). */
  hi: number;
  /** Vielfaches des Sparplan-Grundbetrags. */
  factor: number;
  range: string;
}

export const POWER_LAW_ZONES: readonly PowerLawZone[] = [
  { key: "sehr-guenstig", label: "Sehr günstig", lo: 0, hi: 0.5, factor: 3, range: "unter 0,5×" },
  { key: "guenstig", label: "Günstig", lo: 0.5, hi: 0.8, factor: 2, range: "0,5–0,8×" },
  { key: "fair", label: "Fair", lo: 0.8, hi: 1.2, factor: 1, range: "0,8–1,2×" },
  { key: "erhoeht", label: "Erhöht", lo: 1.2, hi: 2, factor: 0.5, range: "1,2–2×" },
  { key: "ueberhitzt", label: "Überhitzt", lo: 2, hi: Infinity, factor: 0, range: "über 2×" },
];

export function powerLawDays(timeMs: number): number {
  return (timeMs - POWER_LAW_GENESIS_MS) / DAY_MS;
}

/** Fair Value in USD zum Zeitpunkt timeMs (null vor/am Genesis-Tag). */
export function powerLawFairValue(timeMs: number): number | null {
  const days = powerLawDays(timeMs);
  if (!(days > 0)) return null;
  return POWER_LAW_A * Math.pow(days, POWER_LAW_EXPONENT);
}

export function powerLawZone(ratio: number): PowerLawZone {
  return POWER_LAW_ZONES.find((z) => ratio >= z.lo && ratio < z.hi) ?? POWER_LAW_ZONES[POWER_LAW_ZONES.length - 1];
}

/** Wachstum der Fair-Value-Linie in den naechsten 365 Tagen, in Prozent. */
export function powerLawAnnualGrowthPct(timeMs: number): number | null {
  const days = powerLawDays(timeMs);
  if (!(days > 0)) return null;
  return (Math.pow((days + 365.25) / days, POWER_LAW_EXPONENT) - 1) * 100;
}

export interface PowerLawResult {
  /** ISO-Zeitpunkt des verwendeten Preises. */
  asOf: string;
  price: number;
  fairValue: number;
  support: number;
  overheated: number;
  /** Preis / Fair Value. */
  ratio: number;
  /** Abweichung zum Fair Value in Prozent (negativ = darunter). */
  deviationPct: number;
  zone: PowerLawZone;
  annualGrowthPct: number;
}

export function computePowerLaw(price: number, timeMs: number): PowerLawResult | null {
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(timeMs)) return null;
  const fairValue = powerLawFairValue(timeMs);
  const growth = powerLawAnnualGrowthPct(timeMs);
  if (fairValue === null || growth === null) return null;
  const ratio = price / fairValue;
  return {
    asOf: new Date(timeMs).toISOString(),
    price,
    fairValue,
    support: fairValue * POWER_LAW_SUPPORT_MULT,
    overheated: fairValue * POWER_LAW_OVERHEATED_MULT,
    ratio,
    deviationPct: (ratio - 1) * 100,
    zone: powerLawZone(ratio),
    annualGrowthPct: growth,
  };
}

/** Gerundete Zyklus-Hochs und -Tiefs (Tageskurse, USD) fuer den Chart. */
export const POWER_LAW_CYCLE_POINTS: readonly { date: string; price: number; kind: "hoch" | "tief" }[] = [
  { date: "2011-06-08", price: 31.9, kind: "hoch" },
  { date: "2011-11-18", price: 2.0, kind: "tief" },
  { date: "2013-12-04", price: 1150, kind: "hoch" },
  { date: "2015-01-14", price: 170, kind: "tief" },
  { date: "2017-12-17", price: 19700, kind: "hoch" },
  { date: "2018-12-15", price: 3200, kind: "tief" },
  { date: "2021-11-10", price: 69000, kind: "hoch" },
  { date: "2022-11-21", price: 15500, kind: "tief" },
  { date: "2024-03-14", price: 73700, kind: "hoch" },
  { date: "2025-10-06", price: 126000, kind: "hoch" },
];
