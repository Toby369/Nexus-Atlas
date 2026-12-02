import type { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { sendReportPush } from "@/lib/push";
import { evaluateFromData, loadSetupData } from "@/lib/setupLoader";
import {
  matchRadarHit,
  radarAlreadyPushed,
  radarLevelHit,
  radarPushMessage,
  radarPushSkip,
  RADAR_PUSH_KIND,
  RADAR_PUSH_LOCK_HOURS,
  type RadarPushSkip,
  type RadarSignal,
} from "@/lib/radarHit";

// Verarbeitet neue Radar-Signale (radar_signals.checked_at is null) und meldet
// Treffer am Level. Aufgerufen von POST /api/setup/radar (Datenbank-Trigger bei
// jedem neuen Signal) und als Nachpruefung vom 15-Minuten-Setup-Push.
// Nur BTCUSDT wird ausgewertet (Toby handelt nur BTC, 01.12.2026); Signale
// anderer Symbole bekommen nur den Stempel checked_at.

const SINCE_HOURS = 2;

export interface RadarProcessResult {
  claimed: number;
  hits: number;
  pushed: number;
  error?: string;
}

export async function processRadarSignals(admin: ReturnType<typeof getSupabaseAdmin>, nowMs: number): Promise<RadarProcessResult> {
  const result: RadarProcessResult = { claimed: 0, hits: 0, pushed: 0 };
  // Atomar beanspruchen: zwei gleichzeitige Aufrufe pruefen nie dasselbe Signal.
  const { data: claimed, error: claimError } = await admin
    .from("radar_signals")
    .update({ checked_at: new Date(nowMs).toISOString() })
    .is("checked_at", null)
    .gte("received_at", new Date(nowMs - SINCE_HOURS * 3_600_000).toISOString())
    .select("id, symbol, tf, seite, stark, divergenz, w, preis, sent_at, received_at");
  if (claimError) return { ...result, error: claimError.message };
  const signals = ((claimed ?? []) as RadarSignal[]).map((s) => ({
    ...s,
    w: s.w === null ? null : Number(s.w),
    preis: s.preis === null ? null : Number(s.preis),
  }));
  result.claimed = signals.length;
  const btc = signals.filter((s) => s.symbol === "BTCUSDT" && s.preis !== null);
  if (btc.length === 0) return result;

  const release = async (error: string) => {
    // Eingaben nicht ladbar: Stempel zuruecknehmen, damit die Nachpruefung es erneut versucht.
    await admin.from("radar_signals").update({ checked_at: null }).in("id", btc.map((s) => s.id));
    return { ...result, error };
  };
  const loaded = await loadSetupData(admin, nowMs);
  if (!loaded.ok) return release(loaded.error);

  let recentTitles: string[] | null = null;
  for (const s of btc) {
    const idea = matchRadarHit(s, evaluateFromData(loaded.data, nowMs, s.preis));
    if (!idea) {
      await admin.from("radar_signals").update({ level_hit: { hit: false } }).eq("id", s.id);
      continue;
    }
    result.hits += 1;
    const msg = radarPushMessage(s, idea);
    let skip: RadarPushSkip | null = radarPushSkip(s, nowMs);
    if (!skip) {
      if (recentTitles === null) {
        const { data } = await admin
          .from("push_messages")
          .select("title")
          .eq("kind", RADAR_PUSH_KIND)
          .gte("created_at", new Date(nowMs - RADAR_PUSH_LOCK_HOURS * 3_600_000).toISOString());
        recentTitles = (data ?? []).map((r) => r.title as string);
      }
      if (radarAlreadyPushed(msg, recentTitles)) skip = "gesperrt";
    }
    let pushed = false;
    if (!skip) {
      const res = await sendReportPush({ title: msg.title, body: msg.body, url: "/", kind: RADAR_PUSH_KIND, explanation: msg.explanation });
      pushed = res.success;
      if (pushed) {
        recentTitles?.push(msg.title);
        result.pushed += 1;
      }
    }
    await admin.from("radar_signals").update({ level_hit: radarLevelHit(idea), pushed, push_skip: skip }).eq("id", s.id);
  }
  return result;
}
