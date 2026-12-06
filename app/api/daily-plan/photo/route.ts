import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { MAX_PHOTOS, PHOTO_PATH_RE } from "@/lib/dailyPlan";

// Chart-Fotos zum Tagesplan (Toby 06.12.2026: 1-3 pro Tag).
//
//   POST   multipart { date, file }  -> { path }   Foto hochladen (JPEG)
//   GET    ?paths=a,b                -> { urls: { path: url } }  signierte Links, 1 h gueltig
//   DELETE ?path=...                 -> Foto loeschen (Knopf in der App)
//
// Bucket plan-photos ist privat (Migration 20261206200000), nur die
// Service-Role greift zu. proxy.ts verlangt eine Login-Session. Der Pfad kommt
// erst mit dem naechsten Speichern des Plans in daily_plans.data.photos.

const BUCKET = "plan-photos";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BYTES = 2 * 1024 * 1024;
const SIGNED_SECONDS = 3600;

function fail(error: string, status: number) {
  return NextResponse.json({ success: false, error }, { status });
}

export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail("Formular fehlt.", 400);
  }
  const date = String(form.get("date") ?? "");
  const file = form.get("file");
  if (!DATE_RE.test(date)) return fail("date muss im Format JJJJ-MM-TT sein.", 400);
  if (!(file instanceof Blob)) return fail("Datei fehlt.", 400);
  if (file.type !== "image/jpeg") return fail("Nur JPEG.", 415);
  if (file.size > MAX_BYTES) return fail("Foto ist zu gross (max. 2 MB).", 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  // JPEG-Kennung pruefen, nicht nur den angegebenen Typ.
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return fail("Keine JPEG-Datei.", 415);

  try {
    const storage = getSupabaseAdmin().storage.from(BUCKET);
    const { data: existing, error: listError } = await storage.list(date, { limit: 100 });
    if (listError) return fail(listError.message, 500);
    // Grenze serverseitig; geloeschte Fotos zaehlen nicht mehr.
    if ((existing ?? []).length >= MAX_PHOTOS) return fail(`Höchstens ${MAX_PHOTOS} Fotos pro Tag.`, 409);
    const path = `${date}/${crypto.randomUUID()}.jpg`;
    const { error } = await storage.upload(path, bytes, { contentType: "image/jpeg", upsert: false });
    if (error) return fail(error.message, 500);
    return NextResponse.json({ success: true, path });
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err), 500);
  }
}

export async function GET(request: Request) {
  const paths = (new URL(request.url).searchParams.get("paths") ?? "")
    .split(",")
    .filter((p) => PHOTO_PATH_RE.test(p))
    .slice(0, 10);
  if (!paths.length) return NextResponse.json({ success: true, urls: {} });
  try {
    const { data, error } = await getSupabaseAdmin().storage.from(BUCKET).createSignedUrls(paths, SIGNED_SECONDS);
    if (error) return fail(error.message, 500);
    const urls: Record<string, string> = {};
    for (const d of data ?? []) if (d.path && d.signedUrl) urls[d.path] = d.signedUrl;
    return NextResponse.json({ success: true, urls }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err), 500);
  }
}

export async function DELETE(request: Request) {
  const path = new URL(request.url).searchParams.get("path") ?? "";
  if (!PHOTO_PATH_RE.test(path)) return fail("Ungültiger Pfad.", 400);
  try {
    const { error } = await getSupabaseAdmin().storage.from(BUCKET).remove([path]);
    if (error) return fail(error.message, 500);
    return NextResponse.json({ success: true });
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err), 500);
  }
}
