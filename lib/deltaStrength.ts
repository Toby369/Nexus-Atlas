// Einordnung des Kerzen-Deltas: Wie ungewoehnlich ist ein Delta in Prozent des
// Volumens (Δ % = (Taker-Kauf − Taker-Verkauf) / Volumen) FUER DIESE
// ZEITEINHEIT? Die Schwellen aus dem 5-Minuten-Chart (±10–20 %) passen nicht auf
// 4h: dort liegt der Median von |Δ %| bei etwa 4 %, schon +8 % ist deutlich.
//
// Die Verteilung ist fest hinterlegt (wie PERP_FLAT_THRESHOLD_PCT in
// spotPerpFlow.ts), keine Abfrage zur Laufzeit. Grundlage: Binance Perp
// BTCUSDT, 01.06.–27.12.2026, nur vollstaendige Fenster (UTC-Raster),
// 20160 15m-, 5040 1h- und 1260 4h-Kerzen, Taker-Daten der 5m-Klines aufsummiert.
// Neu berechnen: python3 tools/delta-verteilung/berechne.py --von ... --bis ...
// (liest nur oeffentliche Binance-Daten, gibt den Baustein unten aus).
// Rein beschreibend: sagt, wie selten ein Wert ist, nicht, was danach passiert.
// Ein Rueckblick-Test (Teil 1/2, 56 Tage Einzeltrades, 7 Monate Kerzen) fand
// fuer Delta-basierte Signale keinen stabilen Vorteil.

export type DeltaTimeframe = "15m" | "1h" | "4h";
export type DeltaStrengthLevel = "quiet" | "normal" | "clear" | "strong" | "extreme";

/** Perzentile von |Δ %| (Betrag, in Prozentpunkten). */
export interface DeltaDistribution {
  p50: number;
  p75: number;
  p90: number;
  p95: number;
  p99: number;
  /** Median des Kerzenvolumens in BTC, fuer "Volumen im Vergleich". */
  medianVolume: number;
}

export const DELTA_DISTRIBUTION: Record<DeltaTimeframe, DeltaDistribution> = {
  "15m": { p50: 12.3, p75: 20.7, p90: 29.6, p95: 35.7, p99: 46.5, medianVolume: 1099 },
  "1h": { p50: 6.9, p75: 12.2, p90: 17.8, p95: 21.5, p99: 29.7, medianVolume: 4945 },
  "4h": { p50: 4.0, p75: 7.0, p90: 10.0, p95: 12.7, p99: 18.1, medianVolume: 21612 },
};

export const DELTA_LEVEL_LABEL: Record<DeltaStrengthLevel, string> = {
  quiet: "ruhig",
  normal: "normal",
  clear: "deutlich",
  strong: "stark",
  extreme: "extrem",
};

export interface DeltaReading {
  /** ISO-Zeitstempel des Kerzenbeginns. */
  openTime: string;
  volume: number;
  /** Taker-Kauf minus Taker-Verkauf in BTC. */
  delta: number;
  /** Δ in % des Volumens, mit Vorzeichen. */
  deltaPct: number;
  /** Ungefaehrer Perzentil-Rang von |Δ %| (0–100) fuer diese Zeiteinheit. */
  rank: number;
  level: DeltaStrengthLevel;
  /** Volumen als Vielfaches des Median-Volumens dieser Zeiteinheit. */
  volumeRatio: number;
  /** false: Kerze laeuft noch oder es fehlen Minuten. */
  complete: boolean;
}

export function deltaPercent(delta: number, volume: number): number | null {
  if (!Number.isFinite(delta) || !Number.isFinite(volume) || volume <= 0) return null;
  return (delta / volume) * 100;
}

/** Perzentil-Rang von |Δ %| per linearer Interpolation zwischen den Stuetzstellen (0, p50, p75, p90, p95, p99). */
export function deltaRank(absPct: number, tf: DeltaTimeframe): number {
  const d = DELTA_DISTRIBUTION[tf];
  const anchors: [number, number][] = [
    [0, 0],
    [d.p50, 50],
    [d.p75, 75],
    [d.p90, 90],
    [d.p95, 95],
    [d.p99, 99],
  ];
  const x = Math.abs(absPct);
  if (x >= d.p99) return 99.5;
  for (let i = 1; i < anchors.length; i++) {
    const [x1, r1] = anchors[i];
    if (x <= x1) {
      const [x0, r0] = anchors[i - 1];
      return r0 + ((x - x0) / (x1 - x0)) * (r1 - r0);
    }
  }
  return 99.5;
}

export function deltaLevel(absPct: number, tf: DeltaTimeframe): DeltaStrengthLevel {
  const d = DELTA_DISTRIBUTION[tf];
  const x = Math.abs(absPct);
  if (x < d.p50) return "quiet";
  if (x < d.p75) return "normal";
  if (x < d.p90) return "clear";
  if (x < d.p95) return "strong";
  return "extreme";
}

export function buildDeltaReading(input: {
  openTime: string;
  volume: number;
  delta: number;
  tf: DeltaTimeframe;
  complete: boolean;
}): DeltaReading | null {
  const pct = deltaPercent(input.delta, input.volume);
  if (pct === null) return null;
  return {
    openTime: input.openTime,
    volume: input.volume,
    delta: input.delta,
    deltaPct: pct,
    rank: deltaRank(pct, input.tf),
    level: deltaLevel(pct, input.tf),
    volumeRatio: input.volume / DELTA_DISTRIBUTION[input.tf].medianVolume,
    complete: input.complete,
  };
}

// --- 15m aus Minutenkerzen ---------------------------------------------------

const QUARTER_MS = 900_000;
const MIN_MINUTES_FOR_COMPLETE_QUARTER = 14;

export interface MinuteFlowRow {
  open_time: string;
  volume: number;
  taker_buy_base_vol: number | null;
}

/**
 * Die letzten `count` Viertelstunden (UTC-Raster :00/:15/:30/:45) aus Minutenkerzen,
 * aelteste zuerst. Eine Viertelstunde gilt als vollstaendig, wenn sie vorbei ist und
 * mindestens 14 von 15 Minuten da sind. Nicht abgeschlossene Fenster bleiben enthalten
 * (complete=false), damit die laufende Kerze sichtbar ist.
 */
export function buildQuarterReadings(rows: MinuteFlowRow[], nowMs: number, count: number): DeltaReading[] {
  const map = new Map<number, { volume: number; delta: number; minutes: number }>();
  for (const r of rows) {
    const t = Date.parse(r.open_time);
    if (!Number.isFinite(t) || !Number.isFinite(r.volume)) continue;
    const key = Math.floor(t / QUARTER_MS) * QUARTER_MS;
    const cur = map.get(key) ?? { volume: 0, delta: 0, minutes: 0 };
    cur.volume += r.volume;
    cur.delta += 2 * (r.taker_buy_base_vol ?? 0) - r.volume;
    cur.minutes += 1;
    map.set(key, cur);
  }
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(-count)
    .map(([key, v]) =>
      buildDeltaReading({
        openTime: new Date(key).toISOString(),
        volume: v.volume,
        delta: v.delta,
        tf: "15m",
        complete: key + QUARTER_MS <= nowMs && v.minutes >= MIN_MINUTES_FOR_COMPLETE_QUARTER,
      })
    )
    .filter((r): r is DeltaReading => r !== null);
}

// --- 1h -> 4h ---------------------------------------------------------------

const HOUR_MS = 3_600_000;
const BUCKET_HOURS = 4;

export interface HourFlow {
  openTime: string;
  volume: number;
  delta: number;
  /** true, wenn die Stunde abgeschlossen ist und (fast) alle Minuten da sind. */
  complete: boolean;
}

export interface FourHourBucket {
  openTime: string;
  volume: number;
  delta: number;
  hours: HourFlow[];
  /** Alle vier Stunden vorhanden und abgeschlossen. */
  complete: boolean;
}

/** Buendelt Stunden auf das UTC-4h-Raster (00, 04, 08, ...), wie Binance 4h-Kerzen. */
export function bucketHoursTo4h(hours: HourFlow[]): FourHourBucket[] {
  const map = new Map<number, HourFlow[]>();
  for (const h of hours) {
    const t = Date.parse(h.openTime);
    if (!Number.isFinite(t)) continue;
    const key = Math.floor(t / (BUCKET_HOURS * HOUR_MS)) * BUCKET_HOURS * HOUR_MS;
    const list = map.get(key) ?? [];
    list.push(h);
    map.set(key, list);
  }
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([key, list]) => {
      const sorted = [...list].sort((a, b) => Date.parse(a.openTime) - Date.parse(b.openTime));
      return {
        openTime: new Date(key).toISOString(),
        volume: sorted.reduce((s, h) => s + h.volume, 0),
        delta: sorted.reduce((s, h) => s + h.delta, 0),
        hours: sorted,
        complete: sorted.length === BUCKET_HOURS && sorted.every((h) => h.complete),
      };
    });
}

export interface HourConcentration {
  /** Beginn der Stunde mit dem groessten Beitrag in Richtung des Netto-Deltas. */
  openTime: string;
  /** Anteil dieser Stunde am Netto-Delta der 4h-Kerze (0.82 = 82 %; kann > 1 sein, wenn andere Stunden gegenhalten). */
  share: number;
}

/** In welcher Stunde steckt das Delta einer 4h-Kerze? null, wenn das Netto-Delta praktisch 0 ist. */
export function hourConcentration(bucket: FourHourBucket): HourConcentration | null {
  const net = bucket.delta;
  if (bucket.volume <= 0 || Math.abs(net) < bucket.volume * 0.005) return null;
  const sameSign = bucket.hours.filter((h) => Math.sign(h.delta) === Math.sign(net));
  if (sameSign.length === 0) return null;
  const top = sameSign.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  return { openTime: top.openTime, share: top.delta / net };
}
