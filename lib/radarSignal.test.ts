import { describe, expect, it } from "vitest";
import { radarSignalsFromAlarm } from "../supabase/functions/_shared/radarSignalCore";

// Aufbau nach AutarkTrade 4.4.5, server/chart-alarme.js (stelleMeldungZu) und
// server/chart-alarm-momentum.js (daten: symbol, markt, tf, seite, stark, divergenz, w, preis).
const einzel = {
  quelle: "chart",
  regel: "chartAlarm",
  schwere: "warnung",
  symbol: "BTCUSDT",
  chain: "futures",
  meldung: "Momentum BTCUSDT 1 Std: grosser Long-Punkt",
  ts: 1796140800000,
  daten: {
    alarmId: 7,
    art: "momentum",
    symbol: "BTCUSDT",
    treffer: [{ symbol: "BTCUSDT", markt: "futures", tf: "1h", seite: "long", stark: true, divergenz: false, w: -63.4, preis: 86000.5 }],
  },
};

describe("radarSignalsFromAlarm", () => {
  it("liest einen einzelnen Treffer", () => {
    expect(radarSignalsFromAlarm(einzel)).toEqual([
      {
        sent_at: new Date(1796140800000).toISOString(),
        alarm_id: 7,
        symbol: "BTCUSDT",
        markt: "futures",
        tf: "1h",
        seite: "long",
        stark: true,
        divergenz: false,
        w: -63.4,
        preis: 86000.5,
      },
    ]);
  });

  it("liest gebuendelte Treffer, auch wenn daten.symbol leer ist", () => {
    const body = {
      ...einzel,
      symbol: "Momentum",
      daten: {
        alarmId: 7,
        art: "momentum",
        symbol: "",
        treffer: [
          { symbol: "BTCUSDT", markt: "futures", tf: "15m", seite: "short", stark: false, divergenz: true, w: 71, preis: 86100 },
          { symbol: "ethusdt", markt: "spot", tf: "4h", seite: "long", stark: true, divergenz: false, w: -55, preis: 3200 },
        ],
      },
    };
    const rows = radarSignalsFromAlarm(body);
    expect(rows.map((r) => [r.symbol, r.markt, r.tf, r.seite, r.stark, r.divergenz])).toEqual([
      ["BTCUSDT", "futures", "15m", "short", false, true],
      ["ETHUSDT", "spot", "4h", "long", true, false],
    ]);
  });

  it("ignoriert andere Alarmarten und Testmeldungen", () => {
    expect(radarSignalsFromAlarm({ ...einzel, daten: { alarmId: 1, art: "zone", symbol: "BTCUSDT" } })).toEqual([]);
    expect(radarSignalsFromAlarm({ ...einzel, daten: { test: true } })).toEqual([]);
    expect(radarSignalsFromAlarm({ quelle: "hype-radar", regel: "abverkauf", daten: { symbol: "COAIUSDT" } })).toEqual([]);
    expect(radarSignalsFromAlarm(null)).toEqual([]);
  });

  it("verwirft ungueltige Treffer einzeln", () => {
    const body = {
      ...einzel,
      daten: {
        art: "momentum",
        treffer: [
          { symbol: "BTC USDT", markt: "futures", tf: "1h", seite: "long", stark: true },
          { symbol: "BTCUSDT", markt: "futures", tf: "2h", seite: "long", stark: true },
          { symbol: "BTCUSDT", markt: "futures", tf: "1h", seite: "seitwaerts", stark: true },
          null,
          { symbol: "BTCUSDT", tf: "1h", seite: "short", stark: "ja", w: "abc", preis: "86000" },
        ],
      },
    };
    const rows = radarSignalsFromAlarm(body);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ markt: "futures", seite: "short", stark: false, divergenz: false, w: null, preis: 86000, alarm_id: null });
  });

  it("kappt auf 20 Treffer", () => {
    const treffer = Array.from({ length: 30 }, () => ({ symbol: "BTCUSDT", markt: "futures", tf: "5m", seite: "long", stark: false }));
    expect(radarSignalsFromAlarm({ ...einzel, daten: { art: "momentum", treffer } })).toHaveLength(20);
  });
});
