import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { processRadarSignals } from "@/lib/radarProcess";

// POST /api/setup/radar (Toby 02.12.2026, docs/research/RADAR-NEXUS-PLAN_2026-12-01.md)
//
// Prueft neue Momentum-Radar-Signale (radar_signals) gegen die Cluster des
// Setup-Rechners und meldet Treffer per Push (lib/radarProcess.ts). Ausgeloest
// vom Datenbank-Trigger radar_signals_notify bei jedem neuen Signal, also ohne
// Takt. Auth: proxy.ts erlaubt die Route per CRON_SECRET-Bearer-Token
// (lib/authGate.ts SERVICE_ROLE_BEARER_PATHS).

export async function POST() {
  let admin: ReturnType<typeof getSupabaseAdmin>;
  try {
    admin = getSupabaseAdmin();
  } catch (err) {
    return NextResponse.json({ success: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
  const res = await processRadarSignals(admin, Date.now());
  return NextResponse.json({ success: !res.error, ...res }, { status: res.error ? 502 : 200 });
}
