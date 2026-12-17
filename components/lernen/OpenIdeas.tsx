"use client";

import { useState } from "react";
import { INVALID_TF_OPTIONS, fmt, num, type InvalidTf } from "@/lib/dailyPlan";
import {
  IDEA_LABEL,
  ageDays,
  ageText,
  crvOf,
  IDEA_TONE,
  distancePct,
  ideaStats,
  isActiveIdea,
  type PlanIdeaRow,
} from "@/lib/planIdeas";

// Offene Ideen (Toby 13.12.2026, Ideen ohne Zeitverfall): Ideen aus frueheren
// Tagesplaenen, die noch auf den Einstieg warten oder laufen. Kein Verfall:
// Sie enden durch den Markt (verpasst, ungueltig, Ziel, Stop) oder durch
// "Streichen". Dazu die zuletzt beendeten Ideen und die Bilanz aller Ideen.

const TONE_CLASS = {
  up: "text-up",
  down: "text-down",
  accent: "text-accent",
  warn: "text-warn",
  faint: "text-text-faint",
} as const;

const RECENT_MS = 3 * 86_400_000;
const inputCls = "bg-surface border border-border rounded-md px-2 py-1 text-sm text-text min-w-0";

function dayLabel(iso: string): string {
  const [, m, d] = iso.split("-");
  return `${d}.${m}.`;
}

function zurichTime(iso: string): string {
  return new Intl.DateTimeFormat("de-CH", {
    timeZone: "Europe/Zurich",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

export function invalidLine(r: Pick<PlanIdeaRow, "dir" | "invalid_at" | "invalid_tf">): string {
  if (r.invalid_at === null) return "";
  return `${r.invalid_tf.toUpperCase()}-Schluss ${r.dir === "long" ? "unter" : "über"} ${fmt(r.invalid_at)}`;
}

export default function OpenIdeas({
  ideas,
  currentDate,
  price,
  nowMs,
  onChanged,
}: {
  ideas: PlanIdeaRow[];
  /** Ideen dieses Tages stehen im Editor darunter, nicht hier. */
  currentDate: string;
  price: number | null;
  nowMs: number;
  onChanged: () => void;
}) {
  const open = ideas.filter((r) => r.plan_date !== currentDate && isActiveIdea(r.state));
  const recent = ideas.filter(
    (r) => !isActiveIdea(r.state) && r.state !== "cancelled" && r.resolved_at && nowMs - Date.parse(r.resolved_at) < RECENT_MS
  );
  const st = ideaStats(ideas.filter((r) => r.state !== "cancelled"));
  if (!open.length && !recent.length && !st.ideas) return null;

  return (
    <section className="rounded-md border border-border bg-surface-raised p-3 space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm font-medium text-text">Offene Ideen</p>
        <span className="text-[10px] text-text-faint">ohne Zeitverfall</span>
      </div>
      {open.length === 0 ? (
        <p className="text-[11px] text-text-faint">Keine offenen Ideen aus früheren Tagen.</p>
      ) : (
        <ul className="space-y-2">
          {open.map((r) => (
            <IdeaItem key={r.id} r={r} price={price} nowMs={nowMs} onChanged={onChanged} />
          ))}
        </ul>
      )}
      {recent.length > 0 && (
        <div className="space-y-1">
          <p className="text-[11px] text-text-faint">Zuletzt beendet</p>
          <ul className="space-y-0.5">
            {recent.map((r) => (
              <li key={r.id} className="text-[11px] text-text-muted">
                Idee {r.letter} vom {dayLabel(r.plan_date)} · {r.dir === "long" ? "Long" : "Short"} {fmt(r.entry)}:{" "}
                <span className={TONE_CLASS[IDEA_TONE[r.state]]}>{IDEA_LABEL[r.state]}</span>
                {r.r !== null && (r.state === "target" || r.state === "stop") ? ` · ${r.r > 0 ? "+" : ""}${fmt(r.r, 1)} R` : ""}
                {r.resolved_at ? ` · ${zurichTime(r.resolved_at)}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
      {st.ideas > 0 && (
        <p className="text-[11px] text-text-faint border-t border-border pt-1.5">
          Bilanz: {st.ideas} {st.ideas === 1 ? "Idee" : "Ideen"} · {st.triggered} ausgelöst · Ziel {st.target} / Stop {st.stop}
          {st.hitRate !== null ? ` (${fmt(st.hitRate * 100)} %)` : ""} · {st.sumR > 0 ? "+" : ""}
          {fmt(st.sumR, 1)} R · verpasst {st.missed} · ungültig {st.invalid}
          {st.avgAgeAtTriggerDays !== null ? ` · Einstieg im Schnitt nach ${fmt(st.avgAgeAtTriggerDays, 1)} Tagen` : ""}
        </p>
      )}
    </section>
  );
}

function IdeaItem({ r, price, nowMs, onChanged }: { r: PlanIdeaRow; price: number | null; nowMs: number; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [form, setForm] = useState({
    entry: String(r.entry),
    stop: String(r.stop),
    target: String(r.target),
    invalidAt: r.invalid_at === null ? "" : String(r.invalid_at),
    invalidTf: r.invalid_tf,
  });
  const dist = distancePct(r.entry, price);
  const crv = crvOf({ dir: r.dir, entry: r.entry, stop: r.stop, target: r.target, invalidAt: null, invalidTf: "4h" });
  const age = ageDays(r.set_at, nowMs);
  const inv = invalidLine(r);

  async function send(body: Record<string, unknown>) {
    setBusy(true);
    setMsg("");
    try {
      const res = await fetch("/api/plan-ideas", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: r.id, ...body }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) setMsg(json.error ?? `Fehler ${res.status}`);
      else {
        setEditing(false);
        onChanged();
      }
    } catch {
      setMsg("Keine Verbindung.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-md border border-border bg-surface p-2 space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <p className="text-xs text-text">
          <span className="font-medium">Idee {r.letter}</span> vom {dayLabel(r.plan_date)} ·{" "}
          <span className={r.dir === "long" ? "text-up" : "text-down"}>{r.dir === "long" ? "Long" : "Short"}</span>
        </p>
        <p className={`text-[11px] ${TONE_CLASS[IDEA_TONE[r.state]]}`}>{IDEA_LABEL[r.state]}</p>
      </div>
      {r.idea && <p className="text-[11px] text-text-muted line-clamp-2">{r.idea}</p>}
      <p className="text-[11px] text-text-muted font-mono">
        Einstieg {fmt(r.entry)}
        {dist !== null && r.state === "waiting" ? ` (${dist > 0 ? "+" : ""}${fmt(dist, 1)} %)` : ""} · Stop {fmt(r.stop)} · Ziel {fmt(r.target)}
        {crv !== null ? ` · CRV ${fmt(crv, 1)}` : ""}
      </p>
      <p className="text-[11px] text-text-faint">
        {ageText(age)}
        {r.state === "open" && r.triggered_at ? ` · ausgelöst ${zurichTime(r.triggered_at)}` : ""}
        {inv ? ` · ungültig bei ${inv}` : ""}
      </p>
      {r.state === "waiting" && !editing && (
        <div className="flex gap-2 pt-0.5">
          <button type="button" onClick={() => setEditing(true)} className="text-[11px] px-2 py-0.5 rounded border border-border text-text-muted">
            Anpassen
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Idee ${r.letter} vom ${dayLabel(r.plan_date)} streichen?`)) send({ action: "cancel" });
            }}
            className="text-[11px] px-2 py-0.5 rounded border border-border text-text-faint disabled:opacity-40"
          >
            Streichen
          </button>
        </div>
      )}
      {editing && (
        <div className="space-y-1.5 pt-1">
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ["entry", "Einstieg"],
                ["stop", "Stop"],
                ["target", "Ziel"],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="space-y-0.5 block min-w-0">
                <span className="text-[11px] text-text-faint">{label}</span>
                <input
                  inputMode="decimal"
                  value={form[k]}
                  onChange={(e) => setForm({ ...form, [k]: e.target.value })}
                  className={`${inputCls} font-mono w-full`}
                />
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-text-faint">
            <span>Ungültig bei</span>
            <select
              value={form.invalidTf}
              onChange={(e) => setForm({ ...form, invalidTf: e.target.value as InvalidTf })}
              className={inputCls}
              aria-label="Zeitrahmen der Ungültig-Marke"
            >
              {INVALID_TF_OPTIONS.map((tf) => (
                <option key={tf} value={tf}>
                  {tf.toUpperCase()}
                </option>
              ))}
            </select>
            <span>Schluss {r.dir === "long" ? "unter" : "über"}</span>
            <input
              inputMode="decimal"
              value={form.invalidAt}
              onChange={(e) => setForm({ ...form, invalidAt: e.target.value })}
              placeholder="leer = keine"
              className={`${inputCls} font-mono w-28`}
              aria-label="Ungültig-Marke"
            />
          </div>
          <p className="text-[11px] text-text-faint">Neue Zahlen: Nexus prüft die Idee ab jetzt neu.</p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy || num(form.entry) === null}
              onClick={() => send({ action: "update", ...form })}
              className="text-[11px] px-2 py-0.5 rounded border border-accent/40 text-accent disabled:opacity-40"
            >
              Speichern
            </button>
            <button type="button" onClick={() => setEditing(false)} className="text-[11px] px-2 py-0.5 rounded border border-border text-text-faint">
              Abbrechen
            </button>
          </div>
        </div>
      )}
      {msg && <p className="text-[11px] text-down">{msg}</p>}
    </li>
  );
}
