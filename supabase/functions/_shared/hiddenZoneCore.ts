// Ausgeblendete Zonen aus AutarkTrade (Toby 04.12.2026): alte Zonen im Chart
// ausblenden statt loeschen, und Nexus erinnert, wenn der Kurs zurueckkommt.
// Reines TypeScript ohne Laufzeit-Imports, genutzt von send-state-change-push
// (Push) und der Zonen-Kachel (components/ZonesCard.tsx), getestet in
// lib/hiddenZones.test.ts.
//
// Abstand = vom Kurs bis zur NAECHSTEN Kante der Zone in Prozent des Kurses
// (0 = Kurs steht in der Zone). Die Zone ist ein Ziel, keine Vorhersage.

export interface HiddenZone {
  id: number;
  low: number;
  high: number;
  label: string | null;
}

export interface HiddenZoneDistance extends HiddenZone {
  /** "above" = Zone liegt ueber dem Kurs, "below" = darunter, "inside" = Kurs in der Zone. */
  side: "above" | "below" | "inside";
  /** Abstand zur naechsten Kante in % des Kurses, >= 0. */
  distancePct: number;
}

/** Hinweis in der Zonen-Kachel ab diesem Abstand. */
export const HIDDEN_ZONE_NEAR_PCT = 3;
/** Push, sobald eine abgeschlossene 1h-Kerze so nah an die Zone heranreicht. */
export const HIDDEN_ZONE_PUSH_PCT = 1.5;
/** Dieselbe Zone wird hoechstens so oft gemeldet (Tage). */
export const HIDDEN_ZONE_PUSH_REPEAT_DAYS = 7;

export function hiddenZoneDistance(z: HiddenZone, price: number): HiddenZoneDistance {
  const low = Math.min(z.low, z.high);
  const high = Math.max(z.low, z.high);
  if (price >= low && price <= high) return { ...z, low, high, side: "inside", distancePct: 0 };
  if (low > price) return { ...z, low, high, side: "above", distancePct: ((low - price) / price) * 100 };
  return { ...z, low, high, side: "below", distancePct: ((price - high) / price) * 100 };
}

/** Alle ausgeblendeten Zonen mit Abstand, nach Preis absteigend (wie im Chart von oben nach unten). */
export function hiddenZonesByPrice(zones: HiddenZone[], price: number): HiddenZoneDistance[] {
  return zones.map((z) => hiddenZoneDistance(z, price)).sort((a, b) => b.high - a.high || b.low - a.low);
}

/** Ausgeblendete Zonen hoechstens maxPct vom Kurs entfernt, die naechste zuerst. */
export function nearHiddenZones(zones: HiddenZone[], price: number, maxPct = HIDDEN_ZONE_NEAR_PCT): HiddenZoneDistance[] {
  return zones
    .map((z) => hiddenZoneDistance(z, price))
    .filter((d) => d.distancePct <= maxPct)
    .sort((a, b) => a.distancePct - b.distancePct);
}

/**
 * Zonen, an die eine Kerze (Hoch/Tief) bis auf pct herangekommen ist. Mit
 * Hoch/Tief statt Schlusskurs, damit ein kurzer Docht in Richtung Zone reicht.
 */
export function hiddenZonesReached(
  zones: HiddenZone[],
  candle: { high: number; low: number; close: number },
  pct = HIDDEN_ZONE_PUSH_PCT
): HiddenZoneDistance[] {
  return zones
    .filter((z) => {
      const low = Math.min(z.low, z.high);
      const high = Math.max(z.low, z.high);
      return candle.high >= low * (1 - pct / 100) && candle.low <= high * (1 + pct / 100);
    })
    .map((z) => hiddenZoneDistance(z, candle.close))
    .sort((a, b) => a.distancePct - b.distancePct);
}

/** Ganzzahl mit Schweizer Tausender-Apostroph (’), unabhaengig von der ICU-Version (Node/Deno). */
export const fmtPrice = (n: number) => {
  const r = Math.round(n);
  return `${r < 0 ? "−" : ""}${String(Math.abs(r)).replace(/\B(?=(\d{3})+(?!\d))/g, "’")}`;
};

export const hiddenZoneRange = (z: { low: number; high: number }) =>
  z.low === z.high ? fmtPrice(z.low) : `${fmtPrice(z.low)}–${fmtPrice(z.high)}`;

/** Dedupe-Schluessel je Zone (Bereich gehoert dazu: wird die Zone verschoben, darf sie neu melden). */
export const hiddenZonePushKey = (z: HiddenZone) => `hidden:${z.id}:${Math.round(z.low)}-${Math.round(z.high)}`;

export function hiddenZonePushText(d: HiddenZoneDistance): { title: string; body: string } {
  const name = `Ausgeblendete Zone ${hiddenZoneRange(d)}${d.label ? ` (${d.label})` : ""}`;
  const where =
    d.side === "inside"
      ? "Der Kurs steht in der Zone."
      : `Kurs ${d.distancePct.toFixed(1).replace(".", ",")} % ${d.side === "above" ? "darunter" : "darüber"}.`;
  return {
    title: `${name} in Reichweite`,
    body: `${where} Die Zone ist in AutarkTrade ausgeblendet: wieder einblenden und neu beurteilen?`,
  };
}
