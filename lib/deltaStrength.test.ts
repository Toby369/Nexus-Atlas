import { describe, expect, it } from "vitest";
import {
  DELTA_DISTRIBUTION,
  bucketHoursTo4h,
  buildDeltaReading,
  buildQuarterReadings,
  deltaLevel,
  deltaPercent,
  deltaRank,
  hourConcentration,
  type HourFlow,
} from "./deltaStrength";

describe("deltaPercent", () => {
  it("rechnet Δ in % des Volumens, mit Vorzeichen", () => {
    expect(deltaPercent(5600, 34200)).toBeCloseTo(16.4, 1);
    expect(deltaPercent(-1300, 7800)).toBeCloseTo(-16.7, 1);
  });

  it("liefert null bei Volumen 0 oder ungueltigen Werten", () => {
    expect(deltaPercent(10, 0)).toBeNull();
    expect(deltaPercent(Number.NaN, 100)).toBeNull();
  });
});

describe("deltaLevel / deltaRank", () => {
  it("skaliert mit der Zeiteinheit: +8 % ist auf 4h deutlich, auf 1h nur normal", () => {
    expect(deltaLevel(8, "4h")).toBe("clear");
    expect(deltaLevel(8, "1h")).toBe("normal");
  });

  it("setzt die Grenzen genau an die Perzentile", () => {
    const d = DELTA_DISTRIBUTION["4h"];
    expect(deltaLevel(d.p50 - 0.01, "4h")).toBe("quiet");
    expect(deltaLevel(d.p50, "4h")).toBe("normal");
    expect(deltaLevel(d.p75, "4h")).toBe("clear");
    expect(deltaLevel(d.p90, "4h")).toBe("strong");
    expect(deltaLevel(d.p95, "4h")).toBe("extreme");
  });

  it("behandelt negative Werte wie positive (Betrag)", () => {
    expect(deltaLevel(-17, "1h")).toBe(deltaLevel(17, "1h"));
    expect(deltaRank(-17, "1h")).toBeCloseTo(deltaRank(17, "1h"), 6);
  });

  it("interpoliert den Rang zwischen den Stuetzstellen", () => {
    expect(deltaRank(0, "4h")).toBe(0);
    expect(deltaRank(DELTA_DISTRIBUTION["4h"].p50, "4h")).toBeCloseTo(50, 6);
    expect(deltaRank(DELTA_DISTRIBUTION["4h"].p90, "4h")).toBeCloseTo(90, 6);
    // 4h +8 %: zwischen p75 (7.0) und p90 (10.0), also etwa 80
    expect(deltaRank(8, "4h")).toBeCloseTo(80, 0);
    // 1h +16 %: zwischen p75 (12.2) und p90 (17.8), also etwa 85
    expect(deltaRank(16, "1h")).toBeCloseTo(85.2, 0);
  });

  it("deckelt extreme Werte statt ueber 100 zu laufen", () => {
    expect(deltaRank(80, "1h")).toBeLessThan(100);
    expect(deltaLevel(80, "1h")).toBe("extreme");
  });

  it("steigt monoton mit dem Betrag", () => {
    let last = -1;
    for (let x = 0; x <= 40; x += 0.5) {
      const r = deltaRank(x, "1h");
      expect(r).toBeGreaterThanOrEqual(last);
      last = r;
    }
  });
});

describe("buildDeltaReading", () => {
  it("fasst Delta, Rang, Stufe und Volumenverhaeltnis zusammen", () => {
    const r = buildDeltaReading({ openTime: "2026-12-31T00:00:00Z", volume: 34200, delta: 5600, tf: "1h", complete: true });
    expect(r).not.toBeNull();
    expect(r?.level).toBe("clear");
    expect(r?.volumeRatio).toBeCloseTo(34200 / 4945, 6);
    expect(r?.complete).toBe(true);
  });

  it("liefert null ohne Volumen", () => {
    expect(buildDeltaReading({ openTime: "2026-12-31T00:00:00Z", volume: 0, delta: 0, tf: "1h", complete: true })).toBeNull();
  });
});

function hour(openTime: string, volume: number, delta: number, complete = true): HourFlow {
  return { openTime, volume, delta, complete };
}

describe("bucketHoursTo4h", () => {
  it("buendelt auf das UTC-4h-Raster und summiert", () => {
    const hours = [
      hour("2026-12-31T00:00:00Z", 34200, 5600),
      hour("2026-12-31T01:00:00Z", 31200, 119),
      hour("2026-12-31T02:00:00Z", 12000, 899),
      hour("2026-12-31T03:00:00Z", 6800, 240),
      hour("2026-12-31T04:00:00Z", 8900, 536),
    ];
    const b = bucketHoursTo4h(hours);
    expect(b).toHaveLength(2);
    expect(b[0].openTime).toBe("2026-12-31T00:00:00.000Z");
    expect(b[0].volume).toBe(84200);
    expect(b[0].delta).toBe(6858);
    expect(b[0].complete).toBe(true);
    expect(b[1].openTime).toBe("2026-12-31T04:00:00.000Z");
    expect(b[1].hours).toHaveLength(1);
    expect(b[1].complete).toBe(false);
  });

  it("markiert eine 4h-Kerze als unvollstaendig, wenn eine Stunde unvollstaendig ist", () => {
    const hours = [
      hour("2026-12-31T08:00:00Z", 1000, 10),
      hour("2026-12-31T09:00:00Z", 1000, 10),
      hour("2026-12-31T10:00:00Z", 1000, 10),
      hour("2026-12-31T11:00:00Z", 500, 5, false),
    ];
    expect(bucketHoursTo4h(hours)[0].complete).toBe(false);
  });

  it("sortiert und ignoriert ungueltige Zeitstempel", () => {
    const b = bucketHoursTo4h([hour("2026-12-31T05:00:00Z", 1, 1), hour("kaputt", 1, 1), hour("2026-12-31T04:00:00Z", 1, 1)]);
    expect(b).toHaveLength(1);
    expect(b[0].hours.map((h) => h.openTime)).toEqual(["2026-12-31T04:00:00Z", "2026-12-31T05:00:00Z"]);
  });
});

describe("hourConcentration", () => {
  it("findet die Stunde mit dem Hauptanteil des Netto-Deltas (Beispiel 31.12.2026, 01:00 Chartzeit)", () => {
    const [b] = bucketHoursTo4h([
      hour("2026-12-31T00:00:00Z", 34200, 5600),
      hour("2026-12-31T01:00:00Z", 31200, 119),
      hour("2026-12-31T02:00:00Z", 12000, 899),
      hour("2026-12-31T03:00:00Z", 6800, 240),
    ]);
    const c = hourConcentration(b);
    expect(c?.openTime).toBe("2026-12-31T00:00:00Z");
    expect(c?.share).toBeCloseTo(0.82, 2);
  });

  it("kann ueber 100 % liegen, wenn andere Stunden gegenhalten", () => {
    const [b] = bucketHoursTo4h([
      hour("2026-12-31T00:00:00Z", 1000, 300),
      hour("2026-12-31T01:00:00Z", 1000, -100),
      hour("2026-12-31T02:00:00Z", 1000, 0),
      hour("2026-12-31T03:00:00Z", 1000, 0),
    ]);
    expect(hourConcentration(b)?.share).toBeCloseTo(1.5, 6);
  });

  it("liefert null bei praktisch neutralem Netto-Delta", () => {
    const [b] = bucketHoursTo4h([
      hour("2026-12-31T00:00:00Z", 1000, 100),
      hour("2026-12-31T01:00:00Z", 1000, -100),
      hour("2026-12-31T02:00:00Z", 1000, 0),
      hour("2026-12-31T03:00:00Z", 1000, 0),
    ]);
    expect(hourConcentration(b)).toBeNull();
  });
});

describe("15m", () => {
  it("kennt die Verteilung: +24 % ist auf 15m nur deutlich, auf 1h schon stark", () => {
    expect(deltaLevel(24, "15m")).toBe("clear");
    expect(deltaLevel(24, "1h")).toBe("extreme");
    // Interpolation zwischen P75 und P90: etwa 81 (der echte Rang liegt bei 82)
    expect(deltaRank(24, "15m")).toBeGreaterThan(79);
    expect(deltaRank(24, "15m")).toBeLessThan(83);
  });
});

describe("buildQuarterReadings", () => {
  const minute = (iso: string, volume: number, buy: number | null) => ({ open_time: iso, volume, taker_buy_base_vol: buy });
  const quarter = (startIso: string, n: number, volPerMin: number, buyPerMin: number) =>
    Array.from({ length: n }, (_, i) => minute(new Date(Date.parse(startIso) + i * 60_000).toISOString(), volPerMin, buyPerMin));

  it("buendelt Minuten auf das UTC-Viertelstundenraster und rechnet Δ", () => {
    const rows = [...quarter("2026-12-31T00:00:00Z", 15, 10, 7), ...quarter("2026-12-31T00:15:00Z", 15, 10, 3)];
    const r = buildQuarterReadings(rows, Date.parse("2026-12-31T00:40:00Z"), 8);
    expect(r).toHaveLength(2);
    expect(r[0].volume).toBe(150);
    expect(r[0].delta).toBeCloseTo(60, 6); // 2*105 - 150
    expect(r[0].deltaPct).toBeCloseTo(40, 6);
    expect(r[1].deltaPct).toBeCloseTo(-40, 6);
    expect(r[0].complete).toBe(true);
    expect(r[1].complete).toBe(true);
  });

  it("markiert laufende und lueckenhafte Viertelstunden als unvollstaendig", () => {
    const rows = [...quarter("2026-12-31T00:00:00Z", 10, 10, 5), ...quarter("2026-12-31T00:15:00Z", 15, 10, 5), ...quarter("2026-12-31T00:30:00Z", 4, 10, 5)];
    const r = buildQuarterReadings(rows, Date.parse("2026-12-31T00:34:30Z"), 8);
    expect(r.map((x) => x.complete)).toEqual([false, true, false]);
  });

  it("liefert nur die letzten count Fenster und nimmt fehlende Taker-Werte als 0", () => {
    const rows = [...quarter("2026-12-31T00:00:00Z", 15, 1, 1), ...quarter("2026-12-31T00:15:00Z", 15, 1, 1), minute("2026-12-31T00:30:00Z", 2, null)];
    const r = buildQuarterReadings(rows, Date.parse("2026-12-31T01:00:00Z"), 2);
    expect(r).toHaveLength(2);
    expect(r[1].openTime).toBe("2026-12-31T00:30:00.000Z");
    expect(r[1].delta).toBe(-2);
  });

  it("ignoriert ungueltige Zeitstempel", () => {
    expect(buildQuarterReadings([minute("kaputt", 1, 1)], Date.now(), 8)).toEqual([]);
  });
});
