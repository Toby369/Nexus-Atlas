import "server-only";
import type { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { normalizePlan, type DailyPlanData } from "@/lib/dailyPlan";
import { stampScenarios } from "@/lib/planOutcome";
import { PLAN_IDEA_SELECT, ideasFromPlan, parseIdeaRow, planIdeaSync } from "@/lib/planIdeas";

// Tagesplan speichern (PUT /api/daily-plan und /api/plan-ideas): Zeitstempel
// je Szenario setzen (stampScenarios), Plan schreiben, danach die Ideen in
// plan_ideas nachfuehren (Ideen ohne Zeitverfall, Toby 13.12.2026). Klappt
// das Nachfuehren nicht, ist der Plan trotzdem gespeichert; beim naechsten
// Speichern wird es nachgeholt.

type Admin = ReturnType<typeof getSupabaseAdmin>;

export async function savePlan(
  admin: Admin,
  date: string,
  raw: DailyPlanData,
  nowIso = new Date().toISOString()
): Promise<{ data: DailyPlanData; ideasError: string | null }> {
  const { data: prevRow, error: prevError } = await admin.from("daily_plans").select("data").eq("plan_date", date).maybeSingle();
  if (prevError) throw new Error(prevError.message);
  const rawScens = (prevRow?.data as { scens?: { id?: unknown }[] } | null)?.scens;
  const storedIds = new Set((Array.isArray(rawScens) ? rawScens : []).map((s) => s?.id).filter((id): id is string => typeof id === "string"));
  const data = stampScenarios(prevRow?.data ? normalizePlan(prevRow.data) : null, raw, nowIso, storedIds);
  const { error } = await admin
    .from("daily_plans")
    .upsert({ plan_date: date, data, updated_at: nowIso }, { onConflict: "plan_date" });
  if (error) throw new Error(error.message);
  return { data, ideasError: await syncIdeas(admin, date, data, nowIso) };
}

export async function syncIdeas(admin: Admin, date: string, plan: DailyPlanData, nowIso: string): Promise<string | null> {
  const { data: rows, error } = await admin.from("plan_ideas").select(PLAN_IDEA_SELECT).eq("plan_date", date);
  if (error) return error.message;
  const sync = planIdeaSync(
    (rows ?? []).map((r) => parseIdeaRow(r as Record<string, unknown>)),
    ideasFromPlan(date, plan),
    nowIso
  );
  if (sync.inserts.length) {
    const { error: e } = await admin.from("plan_ideas").insert(sync.inserts);
    if (e) return e.message;
  }
  for (const u of sync.updates) {
    const { error: e } = await admin.from("plan_ideas").update(u.patch).eq("id", u.id);
    if (e) return e.message;
  }
  return null;
}
