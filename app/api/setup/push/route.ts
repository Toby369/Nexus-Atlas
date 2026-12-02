import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { evaluateFromData, loadSetupData } from "@/lib/setupLoader";
import { processRadarSignals } from "@/lib/radarProcess";
import { sendReportPush } from "@/lib/push";
import {
  alreadyPushed,
  isQuietHour,
  SETUP_PUSH_KIND,
  SETUP_PUSH_LOCK_HOURS,
  setupPushMessage,
} from "@/lib/setupPush";

// POST /api/setup/push (Toby 23.11.2026, Ausbau A)
//
// Rechnet den Setup-Rechner wie im Reiter "Trade" (lib/setupEngine.ts) und
// schickt einen Push, wenn die erste Idee "steht" und dieselbe Seite am
// selben Cluster in den letzten 6 Stunden noch nicht gemeldet wurde.
// Ruhezeit 23:00-06:00 Schweizer Zeit: kein Push (Toby 26.11.2026). Ein
// Setup, das am Morgen noch steht, kommt danach im ersten Lauf ab 06:00.
// Ausgeloest per pg_cron alle 15 Min (Job setup-push-every-15-min).
// Zwei Datenbank-Abfragen je Lauf: get_setup_inputs() und der Poll-Bundle
// (OI-Aenderung, Masse). Das Tageslimit aus dem Journal kennt nur der
// Browser; der Push nennt es deshalb nicht.
//
// Auth: proxy.ts erlaubt diese Route per CRON_SECRET-Bearer-Token
// (lib/authGate.ts SERVICE_ROLE_BEARER_PATHS).

export async function POST() {
  let admin: ReturnType<typeof getSupabaseAdmin>;
  try {
    admin = getSupabaseAdmin();
  } catch (err) {
    return NextResponse.json({ success: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }

  const nowMs = Date.now();
  // Nachpruefung: Radar-Signale, die der Datenbank-Trigger nicht verarbeitet hat
  // (POST /api/setup/radar). Ein Aufruf; ohne offene Signale kostet es nichts weiter.
  try {
    await processRadarSignals(admin, nowMs);
  } catch (err) {
    console.error("radar-nachpruefung:", err instanceof Error ? err.message : String(err));
  }

  const loaded = await loadSetupData(admin, nowMs);
  if (!loaded.ok) return NextResponse.json({ success: false, error: loaded.error }, { status: 502 });
  const ideas = evaluateFromData(loaded.data, nowMs);

  const first = ideas[0];
  const msg = setupPushMessage(first);
  const state = first ? first.verdict.short : "keine Idee";
  if (!msg) return NextResponse.json({ success: true, pushed: false, state });
  if (isQuietHour(nowMs)) return NextResponse.json({ success: true, pushed: false, state, reason: "Ruhezeit 23-06 Uhr" });

  const { data: recent } = await admin
    .from("push_messages")
    .select("title")
    .eq("kind", SETUP_PUSH_KIND)
    .gte("created_at", new Date(nowMs - SETUP_PUSH_LOCK_HOURS * 3_600_000).toISOString());
  if (alreadyPushed(msg, (recent ?? []).map((r) => r.title as string))) {
    return NextResponse.json({ success: true, pushed: false, state, reason: "schon gemeldet" });
  }

  const res = await sendReportPush({ title: msg.title, body: msg.body, url: "/", kind: SETUP_PUSH_KIND, explanation: msg.explanation });
  return NextResponse.json({ success: true, pushed: res.success, state, error: res.error });
}
