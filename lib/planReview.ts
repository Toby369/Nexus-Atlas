import "server-only";
import type { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { fetchPaged } from "@/lib/fetchPaged";
import { normalizePlan, type DailyPlanData } from "@/lib/dailyPlan";
import type { Candle } from "@/lib/candles";
import {
  RESOLVE_HOURS,
  addDays,
  evaluatePlan,
  matchTrade,
  refineCandles,
  zurichDate,
  zurichDayRange,
  type PlanTrade,
  type ReviewDay,
  type ScenarioOutcome,
} from "@/lib/planOutcome";

// Tagesplan-Rueckblick (Toby 04.12.2026): Plaene, Auswertung der Szenarien an
// den 15m-Kerzen (unklare Kerzen mit 1m verfeinert) und die Trades aus
// AutarkTrade je Tag. Nur serverseitig: autark_trades ist privat.
// Abfragen je Aufruf: Plaene 1, Trades 1, 15m-Kerzen 1-4, 1m hoechstens 1.

type Admin = ReturnType<typeof getSupabaseAdmin>;

interface CandleRow {
  open_time: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

const toCandle = (r: CandleRow): Candle => ({
  openTime: new Date(r.open_time).toISOString(),
  open: Number(r.open),
  high: Number(r.high),
  low: Number(r.low),
  close: Number(r.close),
});

async function loadCandles(admin: Admin, interval: "15m" | "1m", fromMs: number, toMs: number, maxRows: number): Promise<Candle[]> {
  const { rows, error } = await fetchPaged<CandleRow>(
    (a, b) =>
      admin
        .from("candles")
        .select("open_time, open, high, low, close")
        .eq("exchange", "binance")
        .eq("symbol", "BTCUSDT")
        .eq("interval", interval)
        .gte("open_time", new Date(fromMs).toISOString())
        .lt("open_time", new Date(toMs).toISOString())
        .order("open_time", { ascending: true })
        .range(a, b),
    maxRows
  );
  if (error) console.error(`Tagesplan-Rueckblick: Kerzen ${interval}:`, error);
  const step = interval === "15m" ? 15 * 60_000 : 60_000;
  // Nur abgeschlossene Kerzen.
  return rows.map(toCandle).filter((c) => Date.parse(c.openTime) + step <= Date.now());
}

/** Plaene evaluieren; unklare Kerzen einmal mit 1m-Kerzen verfeinern. */
export async function evaluatePlans(
  admin: Admin,
  plans: { date: string; plan: DailyPlanData }[],
  nowMs: number
): Promise<Map<string, ScenarioOutcome[]>> {
  const out = new Map<string, ScenarioOutcome[]>();
  const starts = plans.flatMap((p) => p.plan.scens.map((s) => (s.setAt ? Date.parse(s.setAt) : NaN))).filter(Number.isFinite);
  if (!starts.length) {
    for (const p of plans) out.set(p.date, evaluatePlan(p.plan, p.date, [], nowMs));
    return out;
  }
  const from = Math.max(Math.min(...starts), Math.min(...plans.map((p) => zurichDayRange(p.date).start))) - 15 * 60_000;
  const lastEnd = Math.max(...plans.map((p) => zurichDayRange(p.date).end));
  const to = Math.min(nowMs, lastEnd + RESOLVE_HOURS * 3_600_000);
  const candles = to > from ? await loadCandles(admin, "15m", from, to, 6000) : [];

  const first = plans.map((p) => ({ ...p, outcomes: evaluatePlan(p.plan, p.date, candles, nowMs) }));
  const ambiguous = first.flatMap((p) => p.outcomes.map((o) => o.ambiguousAt).filter((t): t is string => !!t));
  if (!ambiguous.length) {
    for (const p of first) out.set(p.date, p.outcomes);
    return out;
  }
  const times = ambiguous.map((t) => Date.parse(t));
  const fine = await loadCandles(admin, "1m", Math.min(...times), Math.max(...times) + 15 * 60_000, 3000);
  const refined = refineCandles(candles, fine, ambiguous);
  for (const p of plans) out.set(p.date, evaluatePlan(p.plan, p.date, refined, nowMs));
  return out;
}

export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

export async function loadReview(admin: Admin, from: string, to: string, nowMs: number): Promise<ReviewDay[]> {
  const range = { start: zurichDayRange(from).start, end: zurichDayRange(to).end };
  const [plansRes, tradesRes] = await Promise.all([
    admin.from("daily_plans").select("plan_date, data").gte("plan_date", from).lte("plan_date", to),
    admin
      .from("autark_trades")
      .select("trade_id, symbol, side, status, entry_price, exit_price, entry_time, exit_time, net_pnl")
      .is("deleted_in_autark_at", null)
      .gte("entry_time", new Date(range.start).toISOString())
      .lt("entry_time", new Date(range.end).toISOString())
      .order("entry_time", { ascending: true })
      .limit(1000),
  ]);
  if (plansRes.error) throw new Error(plansRes.error.message);
  if (tradesRes.error) throw new Error(tradesRes.error.message);

  const plans = (plansRes.data ?? []).map((r) => ({ date: r.plan_date as string, plan: normalizePlan(r.data) }));
  const byDate = new Map(plans.map((p) => [p.date, p.plan]));
  const outcomes = await evaluatePlans(admin, plans, nowMs);

  const trades: PlanTrade[] = (tradesRes.data ?? []).map((t) => ({
    trade_id: String(t.trade_id),
    symbol: (t.symbol as string | null) ?? null,
    side: (t.side as PlanTrade["side"]) ?? null,
    status: t.status as PlanTrade["status"],
    entry_price: t.entry_price === null ? null : Number(t.entry_price),
    exit_price: t.exit_price === null ? null : Number(t.exit_price),
    entry_time: (t.entry_time as string | null) ?? null,
    exit_time: (t.exit_time as string | null) ?? null,
    net_pnl: t.net_pnl === null ? null : Number(t.net_pnl),
  }));

  return datesBetween(from, to).map((date) => {
    const plan = byDate.get(date) ?? null;
    return {
      date,
      plan,
      outcomes: outcomes.get(date) ?? [],
      trades: trades
        .filter((t) => t.entry_time && zurichDate(Date.parse(t.entry_time)) === date)
        .map((t) => ({ ...t, match: matchTrade(plan, t) })),
    };
  });
}
