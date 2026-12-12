import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { fetchPaged } from "@/lib/fetchPaged";
import type { Candle } from "@/lib/candles";
import { zurichMidnightMs } from "@/lib/planOutcome";
import {
  TREND_RULE_START,
  TREND_WARMUP_CANDLES,
  allowedSide,
  evaluateRuleTrade,
  summarizeRule,
  trendAt,
  trendFromEma,
  type Trend,
  type RuleTrade,
  type RuleTradeInput,
} from "@/lib/trendRule";

// GET /api/trend-rule -> Trend jetzt (1h/4h) und die BTC-Trades seit Teststart
// mit Trend beim Einstieg (lib/trendRule.ts). PRIVAT wie /api/journal:
// autark_trades liest nur die Service-Role; proxy.ts verlangt eine Session.
// Abfragen je Aufruf: Trades 1, 1h-Kerzen 1-4, 4h-Kerzen 1-2, market_features 2.

const H = 3_600_000;
const MAX_TRADES = 100;

interface CandleRow {
  open_time: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

async function loadCandles(interval: "1h" | "4h", fromMs: number): Promise<Candle[]> {
  const { rows, error } = await fetchPaged<CandleRow>(
    (a, b) =>
      getSupabaseAdmin()
        .from("candles")
        .select("open_time, open, high, low, close")
        .eq("exchange", "binance")
        .eq("symbol", "BTCUSDT")
        .eq("interval", interval)
        .gte("open_time", new Date(fromMs).toISOString())
        .order("open_time", { ascending: true })
        .range(a, b),
    6000
  );
  if (error) throw new Error(`Kerzen ${interval}: ${error}`);
  return rows.map((r) => ({
    openTime: new Date(r.open_time).toISOString(),
    open: Number(r.open),
    high: Number(r.high),
    low: Number(r.low),
    close: Number(r.close),
  }));
}

interface FeatureRow {
  candle_open_time: string;
  close_price: number | string | null;
  ema_50: number | string | null;
  ema_200: number | string | null;
}

// "Jetzt" aus market_features (dieselben Werte wie die MTF-Ampel), damit
// Ampel, Leitaussage und Push nie auseinanderlaufen. Fallback: Kerzen.
async function latestFeature(interval: "1h" | "4h"): Promise<{ trend: Trend; openTime: string } | null> {
  const { data, error } = await getSupabaseAdmin()
    .from("market_features")
    .select("candle_open_time, close_price, ema_50, ema_200")
    .eq("symbol", "BTCUSDT")
    .eq("interval", interval)
    .order("candle_open_time", { ascending: false })
    .limit(1)
    .maybeSingle<FeatureRow>();
  if (error || !data) return null;
  const n = (v: number | string | null) => (v === null ? null : Number(v));
  return {
    trend: trendFromEma(n(data.close_price), n(data.ema_50), n(data.ema_200)),
    openTime: new Date(data.candle_open_time).toISOString(),
  };
}

export async function GET() {
  try {
    const startMs = zurichMidnightMs(TREND_RULE_START);
    const now = Date.now();
    const [tradesRes, c1h, c4h, f1h, f4h] = await Promise.all([
      getSupabaseAdmin()
        .from("autark_trades")
        .select("trade_id, symbol, side, status, entry_time, exit_time, stop_loss, net_pnl")
        .like("symbol", "BTC%")
        .eq("status", "closed")
        .is("deleted_in_autark_at", null)
        .gte("entry_time", new Date(startMs).toISOString())
        .order("entry_time", { ascending: false })
        .limit(MAX_TRADES),
      loadCandles("1h", Math.min(startMs, now) - TREND_WARMUP_CANDLES * H),
      loadCandles("4h", Math.min(startMs, now) - TREND_WARMUP_CANDLES * 4 * H),
      latestFeature("1h"),
      latestFeature("4h"),
    ]);
    if (tradesRes.error) throw new Error(tradesRes.error.message);

    const trades: RuleTrade[] = [];
    for (const t of (tradesRes.data ?? []) as RuleTradeInput[]) {
      const at = Date.parse(t.entry_time);
      const r = evaluateRuleTrade(t, trendAt(c1h, at, H), trendAt(c4h, at, 4 * H));
      if (r) trades.push(r);
    }
    const now1h = f1h?.trend ?? trendAt(c1h, now, H);
    const now4h = f4h?.trend ?? trendAt(c4h, now, 4 * H);
    // Schluss der juengsten 1h-Kerze, fuer "Stand: Kerze bis HH:MM".
    const candleCloseIso = f1h ? new Date(Date.parse(f1h.openTime) + H).toISOString() : null;
    return NextResponse.json(
      {
        success: true,
        start: TREND_RULE_START,
        now: { trend1h: now1h, trend4h: now4h, allowed: allowedSide(now1h, now4h), candleClose: candleCloseIso },
        summary: summarizeRule(trades),
        trades,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    return NextResponse.json({ success: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
