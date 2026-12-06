"use client";

import { useEffect, useRef, useState } from "react";
import { MAX_PHOTOS } from "@/lib/dailyPlan";

// Chart-Fotos zum Tagesplan (Toby 06.12.2026: 1-3 pro Tag). Das Foto wird im
// Browser auf hoechstens 1600 px verkleinert (JPEG), dann ueber
// /api/daily-plan/photo in den privaten Bucket geladen. Angezeigt wird es mit
// einem signierten Link, der eine Stunde gilt.

const MAX_EDGE = 1600;
const QUALITY = 0.8;

async function shrinkToJpeg(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Bild lässt sich nicht verkleinern.");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", QUALITY));
  if (!blob) throw new Error("Bild lässt sich nicht umwandeln.");
  return blob;
}

export default function PlanPhotos({
  date,
  photos,
  onChange,
}: {
  date: string;
  photos: string[];
  onChange: (photos: string[]) => void;
}) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const key = photos.join(",");

  useEffect(() => {
    if (!key) return;
    let alive = true;
    fetch(`/api/daily-plan/photo?paths=${encodeURIComponent(key)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        if (alive && j.success) setUrls((u) => ({ ...u, ...j.urls }));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [key]);

  async function add(file: File) {
    setBusy(true);
    setMsg("Lade Foto hoch…");
    try {
      const blob = await shrinkToJpeg(file);
      const form = new FormData();
      form.append("date", date);
      form.append("file", blob, "chart.jpg");
      const res = await fetch("/api/daily-plan/photo", { method: "POST", body: form });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error ?? String(res.status));
      setUrls((u) => ({ ...u, [j.path]: URL.createObjectURL(blob) }));
      onChange([...photos, j.path]);
      setMsg(`Foto gespeichert (${Math.round(blob.size / 1024)} KB).`);
    } catch (err) {
      setMsg(`Foto nicht gespeichert: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function remove(path: string) {
    if (!window.confirm("Dieses Foto löschen?")) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/daily-plan/photo?path=${encodeURIComponent(path)}`, { method: "DELETE" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error ?? String(res.status));
      onChange(photos.filter((p) => p !== path));
      setOpen(null);
      setMsg("Foto gelöscht.");
    } catch (err) {
      setMsg(`Nicht gelöscht: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-text-muted">
          Chart-Fotos ({photos.length}/{MAX_PHOTOS})
        </span>
        {photos.length < MAX_PHOTOS && (
          <label
            className={`text-[11px] px-2 py-0.5 rounded border border-border text-text-muted cursor-pointer ${
              busy ? "opacity-40 pointer-events-none" : ""
            }`}
          >
            + Foto
            <input
              ref={input}
              type="file"
              accept="image/*"
              className="sr-only"
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) add(f);
              }}
            />
          </label>
        )}
      </div>
      {photos.length > 0 && (
        <div className="grid grid-cols-3 gap-1.5">
          {photos.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setOpen(p)}
              className="aspect-[4/3] rounded border border-border bg-surface overflow-hidden"
              aria-label="Foto gross anzeigen"
            >
              {urls[p] ? (
                // eslint-disable-next-line @next/next/no-img-element -- signierter Link, kein next/image
                <img src={urls[p]} alt="Chart-Foto" className="h-full w-full object-cover" />
              ) : (
                <span className="text-[10px] text-text-faint">lädt…</span>
              )}
            </button>
          ))}
        </div>
      )}
      {msg && <p className="text-[11px] text-text-faint">{msg}</p>}
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/85 flex flex-col items-center justify-center p-3 gap-2"
          onClick={() => setOpen(null)}
        >
          {urls[open] && (
            // eslint-disable-next-line @next/next/no-img-element -- signierter Link, kein next/image
            <img src={urls[open]} alt="Chart-Foto" className="max-h-[80vh] max-w-full object-contain" />
          )}
          <div className="flex gap-2" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => setOpen(null)} className="text-xs px-3 py-1 rounded border border-border text-text">
              Schliessen
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => remove(open)}
              className="text-xs px-3 py-1 rounded border border-down/50 text-down"
            >
              Löschen
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
