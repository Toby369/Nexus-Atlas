import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { INVALID_TF_OPTIONS, checkScenario, normalizePlan, num, type InvalidTf } from "@/lib/dailyPlan";
import { PLAN_IDEA_SELECT, parseIdeaRow } from "@/lib/planIdeas";
import { savePlan } from "@/lib/planSave";

// PATCH /api/plan-ideas (Toby 13.12.2026, Ideen ohne Zeitverfall)
//   { id, action: "cancel" }  -> wartende Idee streichen (kein Push)
//   { id, action: "update", entry, stop, target, invalidAt, invalidTf }
//     -> Zahlen einer wartenden Idee anpassen. Geaendert wird das Szenario im
//        Plan ihres Tages (daily_plans), danach laeuft dasselbe Speichern wie
//        beim Tagesplan: neue Zahlen = Auswertung neu ab jetzt.
//
// Auth: proxy.ts sperrt jede /api/*-Route hinter eine Login-Session.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function bad(error: string, status = 400) {
  return NextResponse.json({ success: false, error }, { status });
}

export async function PATCH(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return bad("Ungültiges JSON im Request-Body.");
  }
  const id = typeof body.id === "string" ? body.id : "";
  if (!UUID_RE.test(id)) return bad("id fehlt.");
  const admin = getSupabaseAdmin();
  const { data: rowRaw, error } = await admin.from("plan_ideas").select(PLAN_IDEA_SELECT).eq("id", id).maybeSingle();
  if (error) return bad(error.message, 500);
  if (!rowRaw) return bad("Idee nicht gefunden.", 404);
  const row = parseIdeaRow(rowRaw as Record<string, unknown>);
  if (row.state !== "waiting") return bad("Nur wartende Ideen lassen sich ändern oder streichen.", 409);
  const nowIso = new Date().toISOString();

  if (body.action === "cancel") {
    const { error: e } = await admin
      .from("plan_ideas")
      .update({ state: "cancelled", resolved_at: nowIso, updated_at: nowIso })
      .eq("id", id)
      .eq("state", "waiting");
    if (e) return bad(e.message, 500);
    return NextResponse.json({ success: true });
  }

  if (body.action !== "update") return bad("action muss cancel oder update sein.");
  const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");
  const tf = INVALID_TF_OPTIONS.includes(body.invalidTf as InvalidTf) ? (body.invalidTf as InvalidTf) : "4h";

  const { data: planRow, error: planError } = await admin.from("daily_plans").select("data").eq("plan_date", row.plan_date).maybeSingle();
  if (planError) return bad(planError.message, 500);
  if (!planRow?.data) return bad("Plan der Idee nicht gefunden.", 404);
  const plan = normalizePlan(planRow.data);
  const i = plan.scens.findIndex((s) => s.id === id);
  if (i < 0) return bad("Idee steht nicht mehr im Plan.", 404);
  const sc = {
    ...plan.scens[i],
    entry: str(body.entry),
    stop: str(body.stop),
    target: str(body.target),
    invalidAt: num(str(body.invalidAt)) === null ? "" : str(body.invalidAt),
    invalidTf: tf,
  };
  const check = checkScenario(plan, sc);
  if (!check.onPlan) return bad("Einstieg, Stop und Ziel prüfen: Stop und Ziel auf der richtigen Seite, CRV mindestens 1,5.");
  const next = { ...plan, scens: plan.scens.map((s, j) => (j === i ? sc : s)) };
  try {
    const { ideasError } = await savePlan(admin, row.plan_date, next, nowIso);
    if (ideasError) return bad(ideasError, 500);
    return NextResponse.json({ success: true });
  } catch (err) {
    return bad(err instanceof Error ? err.message : String(err), 500);
  }
}
