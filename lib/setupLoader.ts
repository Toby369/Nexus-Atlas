import type { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { evaluateSetup, parseSwingInputs, type DrawingInput, type SetupIdea, type SwingInputsRow } from "@/lib/setupEngine";
import { hourlySpotNet } from "@/lib/spotHourly";
import { hourlyNoisePct } from "@/lib/veto";
import { fundingPctPer8h } from "@/lib/fundingLevels";
import { summarizePositioning } from "@/lib/positioning";
import { deriveMarketContext } from "@/lib/marketContext";
import { nextHighRiskWindow } from "@/lib/tradingHours";
import { dataDayLabel } from "@/lib/macroGuide";
import { RISK_LABELS, spotDirection4h } from "@/lib/setupPush";
import type { Candle } from "@/lib/candles";
import type { DashboardPollBundle, SpotPressurePoint } from "@/lib/types";

// Gemeinsame Dateneingabe fuer die serverseitigen Setup-Rechner-Routen
// (POST /api/setup/push, Toby 23.11.2026, und POST /api/setup/radar,
// Toby 02.12.2026). Zwei Datenbank-Abfragen: get_setup_inputs() und der
// Poll-Bundle. Der Rechner selbst ist lib/setupEngine.ts.

const BUNDLE_HOURS = 4;

export interface CandleRow {
  open_time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
}

interface SetupInputsRow {
  drawings: DrawingInput[];
  avwaps: { autark_id: number; vwap: number | null }[];
  anchored: { weekly_vwap?: number | null; monthly_vwap?: number | null } | null;
  candles15m: CandleRow[];
  candles1h: CandleRow[];
  spot: SpotPressurePoint[];
  funding_rate: number | null;
  events: { event_key: string; event_date: string }[];
  swing?: SwingInputsRow | null;
}

export interface SetupData {
  x: SetupInputsRow;
  bundle: DashboardPollBundle | null;
  sinceIso: string;
}

export const toCandle = (r: CandleRow): Candle => ({
  openTime: r.open_time,
  open: Number(r.open),
  high: Number(r.high),
  low: Number(r.low),
  close: Number(r.close),
  volume: r.volume === null ? undefined : Number(r.volume),
});

export async function loadSetupData(
  admin: ReturnType<typeof getSupabaseAdmin>,
  nowMs: number
): Promise<{ ok: true; data: SetupData } | { ok: false; error: string }> {
  const sinceIso = new Date(nowMs - BUNDLE_HOURS * 3_600_000).toISOString();
  const [inputsRes, bundleRes] = await Promise.all([
    admin.rpc("get_setup_inputs"),
    admin.rpc("get_dashboard_poll_bundle", { p_since: sinceIso, p_max_points: 300 }),
  ]);
  if (inputsRes.error || !inputsRes.data) return { ok: false, error: inputsRes.error?.message ?? "Keine Eingaben" };
  return {
    ok: true,
    data: { x: inputsRes.data as SetupInputsRow, bundle: (bundleRes.data ?? null) as DashboardPollBundle | null, sinceIso },
  };
}

/** Setup-Rechner auf den geladenen Daten. `priceOverride` ersetzt den letzten 15m-Schluss (z. B. Preis eines Radar-Signals). */
export function evaluateFromData(data: SetupData, nowMs: number, priceOverride?: number | null): SetupIdea[] {
  const { x, bundle, sinceIso } = data;
  const candles15m = x.candles15m.map(toCandle);
  const avwaps: Record<number, number> = {};
  for (const a of x.avwaps) if (a.vwap !== null) avwaps[a.autark_id] = Number(a.vwap);
  const risk = nextHighRiskWindow(nowMs, x.events);
  const positioning = bundle
    ? summarizePositioning(
        [bundle.positioning_binance, bundle.positioning_bybit, bundle.positioning_okx, bundle.positioning_bitget],
        bundle.positioning_binance
      )
    : null;
  const oiChangePct = bundle ? deriveMarketContext(bundle, "4H", sinceIso, nowMs).oiChangePct : null;

  return evaluateSetup({
    price: priceOverride ?? candles15m[candles15m.length - 1]?.close ?? null,
    nowMs,
    candles15m,
    drawings: x.drawings,
    avwaps,
    weeklyVwap: x.anchored?.weekly_vwap != null ? Number(x.anchored.weekly_vwap) : null,
    monthlyVwap: x.anchored?.monthly_vwap != null ? Number(x.anchored.monthly_vwap) : null,
    spotBars: hourlySpotNet(x.spot, nowMs),
    spot4h: spotDirection4h(x.spot, nowMs),
    oiChangePct,
    fundingPct: x.funding_rate === null ? null : fundingPctPer8h(x.funding_rate),
    crowdLongPct: positioning?.crowdLongPct ?? null,
    noisePct: hourlyNoisePct(x.candles1h.map(toCandle)),
    upcomingRisk: risk ? `${RISK_LABELS[risk.id] ?? risk.id} ${risk.inMin === 0 ? "läuft jetzt" : `in ${risk.inMin} Min`}` : null,
    dataDay: dataDayLabel(nowMs, x.events),
    tradesToday: 0,
    lossesInRow: 0,
    swing: parseSwingInputs(x.swing, nowMs),
  }).ideas;
}
