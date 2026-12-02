import { describe, expect, it } from "vitest";
import {
  matchRadarHit,
  parseRadarTitle,
  radarAlreadyPushed,
  radarLevelHit,
  radarPushMessage,
  radarPushSkip,
  type RadarSignal,
} from "./radarHit";
import type { SetupIdea } from "./setupEngine";

const idea = (side: "long" | "short", atCluster: boolean, over: Partial<SetupIdea> = {}): SetupIdea =>
  ({
    side,
    cluster: { lo: 58960, hi: 59531, levels: [{ name: "AVWAP ab 21.11., 07:15" }, { name: "1h, retestzone" }], score: 6, horizon: "intraday" },
    atCluster,
    distancePct: atCluster ? 0 : 1.2,
    entry: 59147,
    stop: 58698,
    stopPct: 0.76,
    stopWidened: false,
    targets: [],
    leverage: 13,
    evidence: [],
    score: 5,
    against: ["Kurs unter dem Wochen-VWAP"],
    halfSize: [],
    vetos: [],
    verdict: { tone: "watch", short: "Long 58'960–59'531 beobachten (5/10)" },
    ...over,
  }) as unknown as SetupIdea;

const signal = (over: Partial<RadarSignal> = {}): RadarSignal => ({
  id: 1,
  symbol: "BTCUSDT",
  tf: "1h",
  seite: "long",
  stark: true,
  divergenz: false,
  w: -57.9,
  preis: 59147,
  sent_at: "2026-12-02T10:00:15.000Z",
  received_at: "2026-12-02T10:00:16.000Z",
  ...over,
});

// 10:00:30 UTC = 11:00:30 Zuerich im Winter (keine Ruhezeit)
const NOON = Date.parse("2026-12-02T10:00:30.000Z");

describe("matchRadarHit", () => {
  it("Treffer: Idee der Signalseite am Cluster", () => {
    const long = idea("long", true);
    expect(matchRadarHit({ seite: "long" }, [idea("short", false), long])).toBe(long);
  });
  it("kein Treffer, wenn die Idee der Seite nicht am Cluster liegt", () => {
    expect(matchRadarHit({ seite: "long" }, [idea("long", false), idea("short", true)])).toBeNull();
  });
  it("kein Treffer ohne Ideen", () => {
    expect(matchRadarHit({ seite: "short" }, [])).toBeNull();
  });
});

describe("radarPushMessage", () => {
  it("Titel, Kontext und Hinweis auf WANN und WO", () => {
    const m = radarPushMessage(signal(), idea("long", true));
    expect(m.title).toBe("Radar Long 1h (gross) · 58'960–59'531");
    expect(m.body).toContain("Kurs 59'147");
    expect(m.body).toContain("5/10 Belege");
    expect(m.body).toContain("Gegenwind: Kurs unter dem Wochen-VWAP");
    expect(m.explanation).toContain("WANN");
    expect(m.explanation).toContain("AVWAP ab 21.11., 07:15, 1h, retestzone");
  });
  it("kleiner Short-Punkt mit Divergenz und Veto, ohne Gegenwind", () => {
    const m = radarPushMessage(
      signal({ seite: "short", stark: false, divergenz: true, tf: "4h" }),
      idea("short", true, { against: [], vetos: ["FOMC-Zinsentscheid in 20 Min"] })
    );
    expect(m.title).toBe("Radar Short 4h (klein) · 58'960–59'531");
    expect(m.body).toContain("mit Divergenz");
    expect(m.body).toContain("kein Gegenwind");
    expect(m.body).toContain("Veto: FOMC-Zinsentscheid in 20 Min");
  });
});

describe("radarLevelHit", () => {
  it("speichert Bereich, Levels und Kontext", () => {
    expect(radarLevelHit(idea("long", true))).toEqual({
      hit: true,
      lo: 58960,
      hi: 59531,
      levels: ["AVWAP ab 21.11., 07:15", "1h, retestzone"],
      score: 5,
      max: 10,
      against: ["Kurs unter dem Wochen-VWAP"],
      vetos: [],
      verdict: "Long 58'960–59'531 beobachten (5/10)",
    });
  });
});

describe("Sperre", () => {
  it("gleiche Seite und ueberlappender Bereich", () => {
    const m = radarPushMessage(signal(), idea("long", true));
    expect(parseRadarTitle("Radar Long 1h (gross) · 58'960–59'531")).toEqual({ side: "long", lo: 58960, hi: 59531 });
    expect(radarAlreadyPushed(m, ["Radar Long 4h (klein) · 59'000–59'600"])).toBe(true);
    expect(radarAlreadyPushed(m, ["Radar Short 1h (gross) · 59'000–59'600"])).toBe(false);
    expect(radarAlreadyPushed(m, ["Radar Long 1h (gross) · 61'000"])).toBe(false);
    expect(radarAlreadyPushed(m, ["Long-Setup steht · 59'000–59'600"])).toBe(false);
  });
});

describe("radarPushSkip", () => {
  it("1h und 4h melden, andere Zeitebenen nur speichern", () => {
    expect(radarPushSkip(signal({ tf: "1h" }), NOON)).toBeNull();
    expect(radarPushSkip(signal({ tf: "4h" }), NOON)).toBeNull();
    for (const tf of ["5m", "15m", "1d", "1w"]) expect(radarPushSkip(signal({ tf }), NOON)).toBe("zeitebene");
  });
  it("Ruhezeit 23-06 Uhr Zuerich", () => {
    // 02:00 UTC = 03:00 Zuerich
    expect(radarPushSkip(signal({ sent_at: "2026-12-02T02:00:00.000Z" }), Date.parse("2026-12-02T02:00:30.000Z"))).toBe("ruhezeit");
  });
  it("zu spaet nach 30 Minuten", () => {
    expect(radarPushSkip(signal(), NOON + 31 * 60_000)).toBe("zu_spaet");
    expect(radarPushSkip(signal(), NOON + 29 * 60_000)).toBeNull();
  });
  it("ohne sent_at zaehlt received_at", () => {
    expect(radarPushSkip(signal({ sent_at: null }), NOON + 40 * 60_000)).toBe("zu_spaet");
  });
});
