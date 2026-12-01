// Momentum-Radar-Signale aus AutarkTrade-Alarmen (Toby 01.12.2026,
// docs/research/RADAR-NEXUS-PLAN_2026-12-01.md, Phase 1). Reines TypeScript
// ohne Laufzeit-Imports, genutzt von webhook-autark und getestet in
// lib/radarSignal.test.ts.
//
// AutarkTrade-Alarm der Art "momentum" (server/chart-alarme.js, stelleMeldungZu):
//   {quelle: "chart", regel: "chartAlarm", daten: {alarmId, art: "momentum",
//    symbol, treffer: [{symbol, markt, tf, seite, stark, divergenz, w, preis}]}, ts}
// `daten.symbol` ist nur bei genau einem Treffer gesetzt, deshalb zaehlt `treffer`.

export const MAX_RADAR_TREFFER = 20;
const TFS = new Set(["5m", "15m", "1h", "4h", "1d", "1w"]);

export interface RadarSignalRow {
  sent_at: string | null;
  alarm_id: number | null;
  symbol: string;
  markt: "futures" | "spot";
  tf: string;
  seite: "long" | "short";
  stark: boolean;
  divergenz: boolean;
  w: number | null;
  preis: number | null;
}

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** Zeilen fuer `radar_signals` aus einem Webhook-Body; leer, wenn es kein Momentum-Alarm ist. */
export function radarSignalsFromAlarm(body: unknown): RadarSignalRow[] {
  if (!body || typeof body !== "object") return [];
  const b = body as Record<string, unknown>;
  const daten = b.daten && typeof b.daten === "object" ? (b.daten as Record<string, unknown>) : null;
  if (!daten || daten.art !== "momentum" || !Array.isArray(daten.treffer)) return [];
  const ts = num(b.ts);
  const sentAt = ts !== null && ts > 0 ? new Date(ts).toISOString() : null;
  const alarmId = num(daten.alarmId);
  const rows: RadarSignalRow[] = [];
  for (const raw of daten.treffer.slice(0, MAX_RADAR_TREFFER)) {
    if (!raw || typeof raw !== "object") continue;
    const t = raw as Record<string, unknown>;
    const symbol = typeof t.symbol === "string" ? t.symbol.toUpperCase() : "";
    if (!/^[A-Z0-9]{2,20}$/.test(symbol)) continue;
    if (t.seite !== "long" && t.seite !== "short") continue;
    if (typeof t.tf !== "string" || !TFS.has(t.tf)) continue;
    rows.push({
      sent_at: sentAt,
      alarm_id: alarmId !== null && Number.isInteger(alarmId) ? alarmId : null,
      symbol,
      markt: t.markt === "spot" ? "spot" : "futures",
      tf: t.tf,
      seite: t.seite,
      stark: t.stark === true,
      divergenz: t.divergenz === true,
      w: num(t.w),
      preis: num(t.preis),
    });
  }
  return rows;
}
