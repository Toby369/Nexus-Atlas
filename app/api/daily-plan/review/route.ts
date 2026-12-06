import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { loadReview } from "@/lib/planReview";
import { planStats } from "@/lib/planOutcome";

// GET /api/daily-plan/review?from=JJJJ-MM-TT&to=JJJJ-MM-TT (Toby 04.12.2026)
// -> je Tag: Plan, Auswertung der Szenarien an den Kursen (auch ohne Trade)
//    und die Trades aus AutarkTrade mit Zuordnung zum Plan; dazu die Statistik.
//
// PRIVAT: enthaelt Trades und PnL. Auth: proxy.ts sperrt jede /api/*-Route
// hinter eine Login-Session; die Route steht bewusst NICHT in
// SERVICE_ROLE_BEARER_PATHS.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 62;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const from = url.searchParams.get("from") ?? "";
  const to = url.searchParams.get("to") ?? from;
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || to < from) {
    return NextResponse.json({ success: false, error: "from/to im Format JJJJ-MM-TT, from <= to." }, { status: 400 });
  }
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= MAX_DAYS) {
    return NextResponse.json({ success: false, error: `Höchstens ${MAX_DAYS} Tage.` }, { status: 400 });
  }
  try {
    const days = await loadReview(getSupabaseAdmin(), from, to, Date.now());
    return NextResponse.json(
      { success: true, days, stats: planStats(days) },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    return NextResponse.json({ success: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
