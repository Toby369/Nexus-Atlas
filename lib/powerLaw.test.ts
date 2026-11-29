import { describe, expect, it } from "vitest";
import {
  POWER_LAW_CYCLE_POINTS,
  computePowerLaw,
  powerLawAnnualGrowthPct,
  powerLawFairValue,
  powerLawZone,
} from "./powerLaw";

const at = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

describe("powerLawFairValue", () => {
  it("liefert am 28.11.2026 (Tag 6538) rund 162'500 USD", () => {
    expect(powerLawFairValue(at("2026-11-28"))).toBeCloseTo(162_533, -1);
  });

  it("gibt null am oder vor dem Genesis-Tag zurueck", () => {
    expect(powerLawFairValue(at("2009-01-03"))).toBeNull();
    expect(powerLawFairValue(at("2008-12-31"))).toBeNull();
  });

  it("waechst monoton mit der Zeit", () => {
    expect(powerLawFairValue(at("2030-01-01"))!).toBeGreaterThan(powerLawFairValue(at("2027-01-01"))!);
  });
});

describe("powerLawZone", () => {
  it("ordnet die Grenzen inklusiv nach unten zu", () => {
    expect(powerLawZone(0.49).key).toBe("sehr-guenstig");
    expect(powerLawZone(0.5).key).toBe("guenstig");
    expect(powerLawZone(0.8).key).toBe("fair");
    expect(powerLawZone(1.2).key).toBe("erhoeht");
    expect(powerLawZone(2).key).toBe("ueberhitzt");
    expect(powerLawZone(50).factor).toBe(0);
  });
});

describe("computePowerLaw", () => {
  it("berechnet Verhaeltnis, Abweichung, Zone und Baender", () => {
    const r = computePowerLaw(95_000, at("2026-11-28"))!;
    expect(r.ratio).toBeCloseTo(0.5845, 3);
    expect(r.deviationPct).toBeCloseTo(-41.55, 1);
    expect(r.zone.key).toBe("guenstig");
    expect(r.zone.factor).toBe(2);
    expect(r.support).toBeCloseTo(r.fairValue * 0.42, 6);
    expect(r.overheated).toBeCloseTo(r.fairValue * 2, 6);
  });

  it("lehnt ungueltige Preise ab", () => {
    expect(computePowerLaw(0, at("2026-11-28"))).toBeNull();
    expect(computePowerLaw(Number.NaN, at("2026-11-28"))).toBeNull();
  });

  it("kein bekanntes Zyklus-Tief lag unter dem Boden von 0,42×", () => {
    for (const p of POWER_LAW_CYCLE_POINTS.filter((c) => c.kind === "tief")) {
      expect(computePowerLaw(p.price, at(p.date))!.ratio).toBeGreaterThanOrEqual(0.415);
    }
  });
});

describe("powerLawAnnualGrowthPct", () => {
  it("liegt Ende 2026 bei rund 37 % und sinkt danach", () => {
    expect(powerLawAnnualGrowthPct(at("2026-11-28"))!).toBeCloseTo(37, 0);
    expect(powerLawAnnualGrowthPct(at("2035-01-01"))!).toBeLessThan(30);
  });
});
