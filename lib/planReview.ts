import "server-only";
import type { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { normalizePlan } from "@/lib/dailyPlan";
import { addDays, matchTrade, zurichDate, zurichDayRange, type PlanTrade, type ReviewDay } from "@/lib/planOutcome";
import { PLAN_IDEA_SELECT, parseIdeaRow } from "@/lib/planIdeas";

// Tagesplan-Rueckblick (Toby 04.12.2026): Plaene, Ideen mit Stand der
// Auswertung (plan_ideas, seit 13.12.2026 ohne Zeitverfall) und die Trades
// aus AutarkTrade je Tag. Nur serverseitig: autark_trades ist privat.
// Abfragen je Aufruf: 3.

type Admin = ReturnType<typeof getSupabaseAdmin>;

export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

export async function loadReview(admin: Admin, from: string, to: string): Promise<ReviewDay[]> {
  const range = { start: zurichDayRange(from).start, end: zurichDayRange(to).end };
  const [plansRes, ideasRes, tradesRes] = await Promise.all([
    admin.from("daily_plans").select("plan_date, data").gte("plan_date", from).lte("plan_date", to),
    admin.from("plan_ideas").select(PLAN_IDEA_SELECT).gte("plan_date", from).lte("plan_date", to).order("letter"),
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
  if (ideasRes.error) throw new Error(ideasRes.error.message);
  if (tradesRes.error) throw new Error(tradesRes.error.message);

  const plans = (plansRes.data ?? []).map((r) => ({ date: r.plan_date as string, plan: normalizePlan(r.data) }));
  const byDate = new Map(plans.map((p) => [p.date, p.plan]));
  const ideas = (ideasRes.data ?? []).map((r) => parseIdeaRow(r as Record<string, unknown>));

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
      outcomes: ideas.filter((i) => i.plan_date === date),
      trades: trades
        .filter((t) => t.entry_time && zurichDate(Date.parse(t.entry_time)) === date)
        .map((t) => ({ ...t, match: matchTrade(plan, t) })),
    };
  });
}
