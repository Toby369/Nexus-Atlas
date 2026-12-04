import { describe, expect, it } from "vitest";
import {
  hiddenZoneDistance,
  hiddenZonePushKey,
  hiddenZonePushText,
  hiddenZonesByPrice,
  hiddenZonesReached,
  nearHiddenZones,
} from "../supabase/functions/_shared/hiddenZoneCore";

// Zonen wie in Tobys Chart am 04.12.2026 (Kurs ~49'600).
const zones = [
  { id: 245, low: 60_432.6, high: 60_703.8, label: "1h, close BOS" },
  { id: 159, low: 61_956.3, high: 62_360, label: "4h, short einstieg bei ablehnung" },
  { id: 160, low: 48_888, high: 48_888, label: "1D, Wick, stophunt, 5.8.24" },
  { id: 2, low: 86_518.7, high: 87_331.9, label: null },
];

describe("hiddenZoneDistance", () => {
  it("misst bis zur naechsten Kante", () => {
    const d = hiddenZoneDistance(zones[0], 59_000);
    expect(d.side).toBe("above");
    expect(d.distancePct).toBeCloseTo(((60_432.6 - 59_000) / 59_000) * 100, 6);
    expect(hiddenZoneDistance(zones[0], 61_000).side).toBe("below");
    expect(hiddenZoneDistance(zones[0], 60_500)).toMatchObject({ side: "inside", distancePct: 0 });
  });

  it("vertauschte Kanten werden geordnet", () => {
    expect(hiddenZoneDistance({ id: 1, low: 100, high: 90, label: null }, 95)).toMatchObject({ low: 90, high: 100, side: "inside" });
  });
});

describe("nearHiddenZones / hiddenZonesByPrice", () => {
  it("nur Zonen in der Naehe, die naechste zuerst", () => {
    expect(nearHiddenZones(zones, 49_600).map((z) => z.id)).toEqual([160]);
    expect(nearHiddenZones(zones, 60_000).map((z) => z.id)).toEqual([245]);
    expect(nearHiddenZones(zones, 60_500).map((z) => z.id)).toEqual([245, 159]);
    expect(nearHiddenZones(zones, 55_000)).toEqual([]);
  });

  it("Liste von oben nach unten wie im Chart", () => {
    expect(hiddenZonesByPrice(zones, 49_600).map((z) => z.id)).toEqual([2, 159, 245, 160]);
  });
});

describe("hiddenZonesReached (Push)", () => {
  it("Docht bis 1,5 % an die Zone genuegt", () => {
    // Hoch 59'550 ist 1,46 % unter 60'432.6.
    expect(hiddenZonesReached(zones, { high: 59_550, low: 58_900, close: 59_200 }).map((z) => z.id)).toEqual([245]);
    expect(hiddenZonesReached(zones, { high: 59_400, low: 58_900, close: 59_200 })).toEqual([]);
  });

  it("Kerze durch die Zone hindurch zaehlt auch", () => {
    expect(hiddenZonesReached(zones, { high: 49_500, low: 48_000, close: 48_200 }).map((z) => z.id)).toEqual([160]);
  });
});

describe("Push-Text", () => {
  it("nennt Bereich, Name und Abstand", () => {
    const t = hiddenZonePushText(hiddenZoneDistance(zones[0], 59_500));
    expect(t.title).toBe("Ausgeblendete Zone 60’433–60’704 (1h, close BOS) in Reichweite");
    expect(t.body).toMatch(/^Kurs 1,6 % darunter\./);
    expect(hiddenZonePushText(hiddenZoneDistance(zones[2], 48_888)).body).toMatch(/^Der Kurs steht in der Zone\./);
  });

  it("Schluessel aendert sich mit dem Bereich", () => {
    expect(hiddenZonePushKey(zones[0])).toBe("hidden:245:60433-60704");
  });
});
