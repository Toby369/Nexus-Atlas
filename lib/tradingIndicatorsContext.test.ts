import { describe, expect, it } from "vitest";
import {
  bucketMinuteDeltas,
  bucketMinuteFlow,
  buildCvdDeltaStrength,
  classifyCvdTrend,
  detectCvdDivergence,
  evaluateGussPullback,
} from "./tradingIndicatorsContext";

describe("evaluateGussPullback", () => {
  it("liefert null/null bei leerem Segment", () => {
    expect(evaluateGussPullback([], [], "up")).toEqual({ touched: null, clean: null });
  });

  it("erkennt einen sauberen, EMA-beruehrenden Pullback im Aufwaertstrend", () => {
    // Swing-Hoch bei 100, dann drei baerische Kerzen abwaerts, deren Docht
    // schliesslich die EMA (97) beruehrt.
    const segment = [
      { open: 96, high: 100, low: 94, close: 97 }, // Ursprungs-Swing-Kerze (ausgenommen)
      { open: 97, high: 97, low: 93, close: 94 },
      { open: 94, high: 94, low: 90, close: 91 },
      { open: 91, high: 92, low: 89, close: 90 },
    ];
    const ema = [99, 98, 96, 95];
    expect(evaluateGussPullback(segment, ema, "up")).toEqual({ touched: true, clean: true });
  });

  it("markiert einen Pullback als nicht 'clean', wenn eine Kerze entgegen der Richtung schliesst", () => {
    const segment = [
      { open: 96, high: 100, low: 94, close: 97 },
      { open: 97, high: 98, low: 93, close: 94 },
      { open: 94, high: 99, low: 93, close: 98 }, // bullische Kerze im Aufwaertstrend-Pullback -> nicht clean
      { open: 98, high: 98, low: 89, close: 90 },
    ];
    const ema = [99, 98, 96, 95];
    expect(evaluateGussPullback(segment, ema, "up").clean).toBe(false);
  });

  it("liefert touched=null, wenn im ganzen Segment kein EMA-Wert bekannt ist", () => {
    const segment = [
      { open: 90, high: 100, low: 90, close: 95 },
      { open: 95, high: 95, low: 92, close: 93 },
    ];
    const ema = [null, null];
    expect(evaluateGussPullback(segment, ema, "up").touched).toBeNull();
  });

  it("erkennt Beruehrung im Abwaertstrend ueber den oberen Docht", () => {
    const segment = [
      { open: 100, high: 100, low: 90, close: 92 }, // Ursprungs-Swing-Tief (ausgenommen)
      { open: 92, high: 96, low: 91, close: 95 },
      { open: 95, high: 99, low: 94, close: 98 },
    ];
    const ema = [90, 94, 98];
    expect(evaluateGussPullback(segment, ema, "down")).toEqual({ touched: true, clean: true });
  });

  it("ist deterministisch fuer denselben Input", () => {
    const segment = [
      { open: 90, high: 100, low: 90, close: 95 },
      { open: 95, high: 95, low: 92, close: 93 },
    ];
    const ema = [98, 97];
    expect(evaluateGussPullback(segment, ema, "up")).toEqual(evaluateGussPullback(segment, ema, "up"));
  });
});

describe("bucketMinuteDeltas", () => {
  const candles1h = [
    { openTime: "2026-01-01T00:00:00.000Z", open: 0, high: 0, low: 0, close: 0 },
    { openTime: "2026-01-01T01:00:00.000Z", open: 0, high: 0, low: 0, close: 0 },
    { openTime: "2026-01-01T02:00:00.000Z", open: 0, high: 0, low: 0, close: 0 },
  ];

  it("summiert 2*taker_buy-volume je 1m-Zeile innerhalb der richtigen 1H-Bucket", () => {
    const minuteRows = [
      { open_time: "2026-01-01T00:05:00.000Z", volume: 10, taker_buy_base_vol: 6 }, // 2*6-10=2
      { open_time: "2026-01-01T00:45:00.000Z", volume: 5, taker_buy_base_vol: 1 }, // 2*1-5=-3
      { open_time: "2026-01-01T01:10:00.000Z", volume: 8, taker_buy_base_vol: 8 }, // 2*8-8=8
      { open_time: "2025-12-31T23:50:00.000Z", volume: 100, taker_buy_base_vol: 0 }, // ausserhalb Fenster
    ];
    expect(bucketMinuteDeltas(candles1h, minuteRows)).toEqual([-1, 8, 0]);
  });

  it("behandelt taker_buy_base_vol=null als 0 (volles Verkaufsdelta)", () => {
    const minuteRows = [{ open_time: "2026-01-01T00:05:00.000Z", volume: 10, taker_buy_base_vol: null }];
    expect(bucketMinuteDeltas(candles1h, minuteRows)).toEqual([-10, 0, 0]);
  });
});

describe("classifyCvdTrend", () => {
  it("liefert null, wenn zu wenig Historie fuer den Lookback vorliegt", () => {
    expect(classifyCvdTrend([1, 2, 3], [1, 3, 6], 5)).toBeNull();
  });

  it("erkennt 'rising' bei deutlichem positiven Nettozuwachs relativ zum Rauschen", () => {
    const delta = [0, 0, 0, 0, 0, 10, 10, 10, 10, 10];
    const cumulative = [0, 0, 0, 0, 0, 10, 20, 30, 40, 50];
    expect(classifyCvdTrend(delta, cumulative, 5)).toBe("rising");
  });

  it("erkennt 'falling' bei deutlichem negativen Nettozuwachs", () => {
    const delta = [0, 0, 0, 0, 0, -10, -10, -10, -10, -10];
    const cumulative = [0, 0, 0, 0, 0, -10, -20, -30, -40, -50];
    expect(classifyCvdTrend(delta, cumulative, 5)).toBe("falling");
  });

  it("erkennt 'flat', wenn sich Ausschlaege innerhalb des Lookback-Fensters aufheben", () => {
    const delta = [0, 0, 0, 0, 0, 100, -100, 100, -100, 0];
    const cumulative = [0, 0, 0, 0, 0, 100, 0, 100, 0, 0];
    expect(classifyCvdTrend(delta, cumulative, 5)).toBe("flat");
  });
});

describe("detectCvdDivergence", () => {
  it("erkennt eine baerische Divergenz (hoeheres Preis-Pivot-Hoch, tieferer CVD-Wert)", () => {
    const closeValues = [1, 2, 9, 2, 1, 2, 3, 2, 10, 2, 1];
    const candles = closeValues.map((close, i) => ({
      openTime: `2026-01-01T${String(i).padStart(2, "0")}:00:00.000Z`,
      open: close,
      high: close,
      low: close,
      close,
    }));
    const cumulative = [0, 0, 50, 0, 0, 0, 0, 0, 20, 0, 0];
    expect(detectCvdDivergence(candles, cumulative, 2)).toEqual({
      type: "bearish",
      atOpenTime: "2026-01-01T08:00:00.000Z",
    });
  });

  it("erkennt eine bullische Divergenz (tieferes Preis-Pivot-Tief, hoeherer CVD-Wert)", () => {
    const closeValues = [10, 9, 1, 9, 10, 9, 8, 9, 0, 9, 10];
    const candles = closeValues.map((close, i) => ({
      openTime: `2026-01-01T${String(i).padStart(2, "0")}:00:00.000Z`,
      open: close,
      high: close,
      low: close,
      close,
    }));
    const cumulative = [0, 0, 10, 0, 0, 0, 0, 0, 40, 0, 0];
    expect(detectCvdDivergence(candles, cumulative, 2)).toEqual({
      type: "bullish",
      atOpenTime: "2026-01-01T08:00:00.000Z",
    });
  });

  it("liefert null ohne erkennbare Pivots (monoton steigende Serie)", () => {
    const closeValues = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const candles = closeValues.map((close, i) => ({
      openTime: `2026-01-01T${String(i).padStart(2, "0")}:00:00.000Z`,
      open: close,
      high: close,
      low: close,
      close,
    }));
    const cumulative = closeValues.map((_, i) => i);
    expect(detectCvdDivergence(candles, cumulative, 2)).toBeNull();
  });
});

describe("bucketMinuteFlow", () => {
  const candles = [
    { openTime: "2026-12-31T00:00:00Z", open: 1, high: 1, low: 1, close: 1 },
    { openTime: "2026-12-31T01:00:00Z", open: 1, high: 1, low: 1, close: 1 },
  ];

  it("liefert Delta, Volumen und Minutenzahl je Stunde und stimmt mit bucketMinuteDeltas ueberein", () => {
    const rows = [
      { open_time: "2026-12-31T00:00:00Z", volume: 10, taker_buy_base_vol: 7 }, // +4
      { open_time: "2026-12-31T00:01:00Z", volume: 10, taker_buy_base_vol: 3 }, // -4
      { open_time: "2026-12-31T00:02:00Z", volume: 5, taker_buy_base_vol: null }, // -5
      { open_time: "2026-12-31T01:00:00Z", volume: 8, taker_buy_base_vol: 6 }, // +4
      { open_time: "2026-12-30T23:59:00Z", volume: 99, taker_buy_base_vol: 99 }, // ausserhalb
    ];
    const flow = bucketMinuteFlow(candles, rows);
    expect(flow.delta).toEqual([-5, 4]);
    expect(flow.volume).toEqual([25, 8]);
    expect(flow.minutes).toEqual([3, 1]);
    expect(bucketMinuteDeltas(candles, rows)).toEqual(flow.delta);
  });
});

describe("buildCvdDeltaStrength", () => {
  // Acht Stunden ab 31.12.2026 00:00 UTC: die Stunden 00-03 bilden eine 4h-Kerze (Beispiel aus den Lernkarten),
  // 04-07 die naechste, von der erst zwei Stunden da sind.
  const hoursIso = [0, 1, 2, 3, 4, 5].map((h) => `2026-12-31T0${h}:00:00Z`);
  const candles = hoursIso.map((openTime) => ({ openTime, open: 1, high: 1, low: 1, close: 1 }));
  const flow = {
    delta: [5600, 119, 899, 240, 536, -152],
    volume: [34200, 31200, 12000, 6800, 8900, 6500],
    minutes: [60, 60, 60, 60, 60, 60],
  };

  it("ordnet die letzte abgeschlossene 4h-Kerze ein und nennt die Stunde mit dem Hauptanteil", () => {
    const now = Date.parse("2026-12-31T05:30:00Z"); // 05:00-Stunde laeuft noch
    const s = buildCvdDeltaStrength(candles, flow, now);
    expect(s?.quarters).toEqual([]);
    expect(s).not.toBeNull();
    expect(s?.fourHour?.openTime).toBe("2026-12-31T00:00:00.000Z");
    expect(s?.fourHour?.level).toBe("clear");
    expect(s?.fourHour?.concentration?.openTime).toBe("2026-12-31T00:00:00Z");
    expect(s?.fourHour?.concentration?.share).toBeCloseTo(0.82, 2);
    expect(s?.fourHourRunning?.hoursSoFar).toBe(2);
    expect(s?.fourHourRunning?.complete).toBe(false);
    // die laufende Stunde ist als unvollstaendig markiert
    expect(s?.hours[s.hours.length - 1].complete).toBe(false);
    expect(s?.hours[s.hours.length - 2].complete).toBe(true);
  });

  it("markiert Stunden mit zu wenigen Minuten als unvollstaendig", () => {
    const thin = { ...flow, minutes: [60, 60, 20, 60, 60, 60] };
    const s = buildCvdDeltaStrength(candles, thin, Date.parse("2026-12-31T06:00:00Z"));
    expect(s?.hours[2].complete).toBe(false);
    expect(s?.fourHour).toBeNull(); // die einzige volle 4h-Kerze hat eine unvollstaendige Stunde
  });

  it("liefert null ohne verwertbares Volumen", () => {
    expect(buildCvdDeltaStrength(candles, { delta: [0, 0, 0, 0, 0, 0], volume: [0, 0, 0, 0, 0, 0], minutes: [0, 0, 0, 0, 0, 0] }, Date.now())).toBeNull();
  });
});
