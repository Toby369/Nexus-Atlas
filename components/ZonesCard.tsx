"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useLivePriceData } from "@/components/LivePriceDataProvider";
import StepCard from "@/components/StepCard";
import { zonesInfo } from "@/lib/panelInfo";
import { entryZone, isAtZone, leverageForStop, nearestLiquidationTargets, nearestZones, stopBehindZone, type LiquidationTarget, type ZoneRow } from "@/lib/zones";
import { fetchAutarkSyncStatus, isSyncStale, AUTARK_SYNC_STALE_MINUTES, type AutarkSyncStatus, type OwnZone } from "@/lib/ownZones";
import { computeTpSuggestions, type TpSuggestion } from "@/lib/tpStandard";
import { zoneKey } from "@/lib/zoneHistory";
import type { ZoneWatchView } from "@/lib/zoneWatchContext";
import {
  HIDDEN_ZONE_NEAR_PCT,
  hiddenZonesByPrice,
  nearHiddenZones,
  type HiddenZone,
  type HiddenZoneDistance,
} from "@/lib/hiddenZones";

// Zonen-Kachel (Schritt 2 im Dashboard, Toby 22.10.2026): naechste
// Verkaeufer-Zone ueber und Kaeufer-Zone unter dem Live-Kurs, mit Abstand,
// Chance-Risiko (Stop hinter der Einstiegszone, mind. 0,5 %) und TP-Standard. Die 4H-Koerperfrage
// beantwortet der Regelcheck (lib/ruleCheck.ts).
// 27.10.2026: eigene Zonen haben Vorrang (Nexus-Keylevels nur Abgleich), dazu
// je Seite die naechste Liquidations-Zone als Ziel (Regelwerk Punkt 7).
// 29.10.2026: Zonen kommen aus AutarkTrade (Bereich + Name, Sync alle 5 Min);
// dann keine Handeingabe mehr, dafuer "Stand HH:MM" und eine Warnung, wenn
// der Sync laenger als 30 Min schweigt.
// 20.11.2026: Zonen mit Gedaechtnis (lib/zoneHistory.ts): unter jeder Zone ihre
// Geschichte (Beruehrungen, Fehlausbruch, Bruch, Retest), berechnet aus den
// Kerzen der Zeiteinheit im Namen.
// 04.12.2026: in AutarkTrade ausgeblendete Zonen. Nexus rechnet nicht mit
// ihnen, zeigt aber einen Hinweis, sobald der Kurs bis HIDDEN_ZONE_NEAR_PCT
// herankommt, und klappbar die ganze Liste (wo liegt was Verstecktes).

const fmt = (n: number) => n.toLocaleString("de-CH", { maximumFractionDigits: 0 });
const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("de-CH", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Zurich" });
const STALE_CHECK_MS = 60_000;

function verdictText(s: TpSuggestion | undefined): string {
  if (!s || s.distancePct === null) return "";
  if (!s.standard) return "kein Trade (unter 1 %)";
  return `Standard ${s.standard.id} (TP ${s.standard.marginPct} %)${s.againstDaily ? " · ⚠ gegen 1D" : ""}`;
}

function ZoneBox({
  zone,
  suggestion,
  stopPct,
  history,
}: {
  zone: ZoneRow;
  suggestion?: TpSuggestion;
  stopPct?: number;
  history?: string;
}) {
  const sell = zone.role === "R";
  const sign = sell ? "+" : "−";
  return (
    <div
      className={`grid grid-cols-[1fr_auto] gap-x-3 rounded-md border px-3 py-2 text-xs ${
        sell ? "border-down/40 bg-down/10" : "border-up/40 bg-up/10"
      }`}
    >
      <span className={`font-semibold ${sell ? "text-down" : "text-up"}`}>
        {zone.role}
        {zone.label && <span className="font-normal text-text-muted"> · {zone.label}</span>}
      </span>
      <span className="font-mono tabular text-text">
        {zone.low === zone.high ? fmt(zone.price) : `${fmt(zone.low)}–${fmt(zone.high)}`}
      </span>
      <span className="col-span-2 text-text-muted">
        {sign}
        {zone.distancePct.toFixed(1)} %
        {suggestion && stopPct && (
          <>
            {" · CRV "}
            {(zone.distancePct / stopPct).toFixed(1)}
            {` · Stop ${stopPct.toFixed(2)} % · ${leverageForStop(stopPct)}x`}
            {" · "}
            <span className={suggestion.standard ? "text-text" : "text-down"}>{verdictText(suggestion)}</span>
          </>
        )}
      </span>
      {history && <span className="col-span-2 mt-1 border-t border-border/40 pt-1 text-[11px] text-text-faint">{history}</span>}
    </div>
  );
}

/** Phase 3: Kurs steht an einer eigenen Zone -- was passiert dort seit dem Eintritt (neutral). */
function ZoneWatchBox({ watch }: { watch: ZoneWatchView }) {
  return (
    <div className="rounded-md border border-accent/50 bg-accent/10 px-3 py-2 text-xs">
      <p className="flex justify-between gap-3 font-semibold text-accent">
        <span>
          In der Zone{watch.label && <span className="font-normal text-text-muted"> · {watch.label}</span>}
        </span>
        <span className="font-mono tabular text-text">
          {watch.low === watch.high ? fmt(watch.low) : `${fmt(watch.low)}–${fmt(watch.high)}`}
        </span>
      </p>
      {watch.lines.map((l) => (
        <p key={l} className="text-text-muted">
          {l}
        </p>
      ))}
      <p className="text-[11px] text-text-faint">Stand {fmtTime(watch.asOf)} (15m)</p>
    </div>
  );
}

const hiddenRange = (d: { low: number; high: number }) => (d.low === d.high ? fmt(d.low) : `${fmt(d.low)}–${fmt(d.high)}`);

function hiddenDistanceText(d: HiddenZoneDistance): string {
  if (d.side === "inside") return "Kurs in der Zone";
  return `${d.side === "above" ? "+" : "−"}${d.distancePct.toFixed(1)} %`;
}

/** Ausgeblendete Zonen: Hinweis fuer nahe, klappbare Liste fuer alle. */
function HiddenZonesSection({
  zones,
  price,
  histories,
}: {
  zones: HiddenZone[];
  price: number | null;
  histories: Record<string, string>;
}) {
  if (zones.length === 0 || price === null) return null;
  const near = nearHiddenZones(zones, price);
  const all = hiddenZonesByPrice(zones, price);
  return (
    <div className="space-y-1.5">
      {near.map((d) => (
        <div key={d.id} className="rounded-md border border-dashed border-warn/60 bg-warn/10 px-3 py-2 text-xs">
          <p className="flex justify-between gap-3 font-semibold text-warn">
            <span>
              ⚠ Ausgeblendete Zone in der Nähe
              {d.label && <span className="font-normal text-text-muted"> · {d.label}</span>}
            </span>
            <span className="font-mono tabular text-text">{hiddenRange(d)}</span>
          </p>
          <p className="text-text-muted">
            {hiddenDistanceText(d)} · in AutarkTrade versteckt, Nexus rechnet nicht mit ihr. Wieder einblenden?
          </p>
          {histories[zoneKey(d.low, d.high)] && (
            <p className="mt-1 border-t border-border/40 pt-1 text-[11px] text-text-faint">{histories[zoneKey(d.low, d.high)]}</p>
          )}
        </div>
      ))}
      <details className="text-xs">
        <summary className="cursor-pointer text-[11px] text-text-faint">
          Ausgeblendet in AutarkTrade ({all.length}) · Hinweis ab {HIDDEN_ZONE_NEAR_PCT} %
        </summary>
        <ul className="mt-1 space-y-0.5">
          {all.map((d) => (
            <li key={d.id} className="grid grid-cols-[1fr_auto] gap-x-3 text-text-muted">
              <span className="truncate">{d.label ?? "(ohne Namen)"}</span>
              <span className="font-mono tabular text-text">
                {hiddenRange(d)} <span className="text-text-faint">{hiddenDistanceText(d)}</span>
              </span>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function fmtUsdM(usd: number): string {
  return usd >= 1e9 ? `${(usd / 1e9).toFixed(1)} Mrd. $` : `${Math.round(usd / 1e6)} Mio. $`;
}

function LiqLine({ dir, target }: { dir: "↑" | "↓"; target: LiquidationTarget | null }) {
  if (!target) return null;
  return (
    <p className="text-xs text-text-muted">
      <span className="text-accent">Liquidations-Ziel {dir}</span>{" "}
      <span className="font-mono tabular text-text">
        {fmt(target.low)}–{fmt(target.high)}
      </span>{" "}
      · {dir === "↑" ? "+" : "−"}
      {target.distancePct.toFixed(1)} % · {fmtUsdM(target.massUsd)}
    </p>
  );
}

function OwnZonesEditor({
  ownZones,
  nexusLevels,
  price,
  autark,
  sync,
  stale,
  suggestions,
}: {
  ownZones: OwnZone[];
  nexusLevels: { price: number }[];
  price: number | null;
  autark: boolean;
  sync: AutarkSyncStatus | null;
  stale: boolean;
  suggestions: { price: number; role: "R" | "S"; text: string }[];
}) {
  const router = useRouter();
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nexus = nearestZones(nexusLevels, price, 1);

  async function send(method: "POST" | "DELETE", payload: object) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/own-zones", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error ?? `HTTP ${res.status}`);
      setInput("");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  // Eingabe wie im Chart: "82'250", "82 250" oder "82250".
  const parsed = Number(input.replace(/['’\s]/g, "").replace(",", "."));

  return (
    <div className="space-y-2 border-t border-border/60 pt-2">
      {autark ? (
        <>
          <p className="text-[11px] uppercase tracking-[0.12em] text-text-faint">
            Zonen aus AutarkTrade{sync?.lastSyncAt ? ` · Stand ${fmtTime(sync.lastSyncAt)}` : ""}
            {sync?.tradeCount != null ? ` · Journal ${sync.tradeCount} Trades` : ""}
          </p>
          {stale && (
            <p className="text-xs text-warn">
              Seit über {AUTARK_SYNC_STALE_MINUTES} Minuten kein Abgleich mit AutarkTrade: Zonen evtl. veraltet. Läuft
              AutarkTrade auf dem VPS?
            </p>
          )}
        </>
      ) : (
        <p className="text-[11px] uppercase tracking-[0.12em] text-text-faint">Deine Zonen aus dem Chart</p>
      )}
      {autark ? null : ownZones.length === 0 ? (
        <p className="text-xs text-text-muted">Noch keine eingetragen: Nexus rechnet mit den eigenen Keylevels.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {ownZones.map((z) => (
            <span key={z.id} className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 text-xs">
              <span className="font-mono tabular text-text">{fmt(z.price)}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => send("DELETE", { id: z.id })}
                aria-label={`Zone ${fmt(z.price)} löschen`}
                className="px-1 text-text-faint hover:text-down"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {!autark && (
        <>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (Number.isFinite(parsed) && parsed > 0) send("POST", { price: parsed });
          }}
        >
          <input
            inputMode="decimal"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="z. B. 82'250"
            className="w-32 rounded border border-border bg-surface-raised px-2 py-1 text-xs font-mono text-text"
          />
          <button
            type="submit"
            disabled={busy || !(Number.isFinite(parsed) && parsed > 0)}
            className="rounded border border-accent/40 px-3 py-1 text-xs text-accent disabled:opacity-40"
          >
            Hinzufügen
          </button>
        </form>
        {error && <p className="text-xs text-down">{error}</p>}
        </>
      )}
      {ownZones.length > 0 &&
        price !== null &&
        suggestions
          .filter((sg) => (sg.role === "R") === (sg.price > price))
          .map((sg) => (
            <p key={sg.text} className="text-[11px] text-text-muted">
              <span className="text-accent">Fehlt bei dir:</span> {sg.text}
            </p>
          ))}
      {ownZones.length > 0 && (nexus.above[0] || nexus.below[0]) && (
        <p className="text-[11px] text-text-faint">
          Nexus-Abgleich:{" "}
          {[nexus.above[0] && `↑ ${fmt(nexus.above[0].price)}`, nexus.below[0] && `↓ ${fmt(nexus.below[0].price)}`]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
    </div>
  );
}

export default function ZonesCard({
  keyLevels,
  ownZones,
  nexusLevels,
  liquidationZones,
  dailyTrend,
  autarkSync,
  zoneHistories = {},
  zoneWatches = [],
  zoneSuggestions = [],
  hiddenZones = [],
  hiddenZoneHistories = {},
}: {
  /** Aktive Levels: eigene Zonen, falls vorhanden, sonst Nexus-Keylevels. */
  keyLevels: { price: number; low?: number | null; high?: number | null; label?: string | null }[];
  ownZones: OwnZone[];
  autarkSync: AutarkSyncStatus | null;
  nexusLevels: { price: number }[];
  liquidationZones: { side: "long" | "short"; priceLow: number; priceHigh: number; massUsd: number }[];
  dailyTrend: "bullish" | "bearish" | null;
  /** Geschichte je eigener Zone, Schluessel zoneKey(low, high). */
  zoneHistories?: Record<string, string>;
  /** Phase 3: Beobachtung je Zone, an der der Kurs beim Laden stand. */
  zoneWatches?: ZoneWatchView[];
  /** Phase 5: gedrehte Nexus-Keylevels ohne eigene Zone (nur Vorschlag). */
  zoneSuggestions?: { price: number; role: "R" | "S"; text: string }[];
  /** In AutarkTrade ausgeblendete Zonen (nur Hinweis, keine Rechnung). */
  hiddenZones?: HiddenZone[];
  /** Geschichte je ausgeblendeter Zone, Schluessel zoneKey(low, high). */
  hiddenZoneHistories?: Record<string, string>;
}) {
  const { latest } = useLivePriceData();
  const price = latest?.last_price ?? null;
  const { above, below } = nearestZones(keyLevels, price);
  const [longS, shortS] = computeTpSuggestions(keyLevels, price, dailyTrend);
  const liq = nearestLiquidationTargets(liquidationZones, price);
  // Stop hinter der Zone, an der eingestiegen wuerde (Long unten, Short oben).
  const longStop = price !== null ? stopBehindZone("long", entryZone(keyLevels, price, "long"), price).stopPct : undefined;
  const shortStop = price !== null ? stopBehindZone("short", entryZone(keyLevels, price, "short"), price).stopPct : undefined;
  const autark = ownZones.some((z) => z.source === "autark");
  const [stale, setStale] = useState(false);
  const [freshSyncAt, setFreshSyncAt] = useState<string | null>(null);
  const propSyncAt = autarkSync?.lastSyncAt ?? null;
  const lastSyncAt =
    freshSyncAt && (!propSyncAt || Date.parse(freshSyncAt) > Date.parse(propSyncAt)) ? freshSyncAt : propSyncAt;
  useEffect(() => {
    if (!autark) return;
    // 22.11.2026: Der Stand kam nur beim Laden der Seite mit. Blieb die Seite
    // offen, meldete sie nach 30 Min "kein Abgleich", obwohl der Sync lief.
    // Erst wenn der bekannte Stand veraltet wirkt, frisch nachfragen (eine
    // kleine Abfrage, nur dann).
    let cancelled = false;
    const check = async () => {
      if (!isSyncStale(lastSyncAt, Date.now())) {
        setStale(false);
        return;
      }
      const fresh = await fetchAutarkSyncStatus();
      if (cancelled) return;
      const at = fresh?.lastSyncAt ?? lastSyncAt;
      if (at !== lastSyncAt) setFreshSyncAt(at);
      setStale(isSyncStale(at, Date.now()));
    };
    check();
    const interval = setInterval(check, STALE_CHECK_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [autark, lastSyncAt]);
  const baseLine =
    price === null
      ? "Kein Live-Kurs"
      : [above[0] && `↑ ${fmt(above[0].price)} +${above[0].distancePct.toFixed(1)} %`, below[0] && `↓ ${fmt(below[0].price)} −${below[0].distancePct.toFixed(1)} %`]
          .filter(Boolean)
          .join(" · ") || "Keine Zonen in der Nähe";
  const hiddenNear = price !== null && nearHiddenZones(hiddenZones, price).length > 0;
  const line = [baseLine, autark && stale && "⚠ Zonen veraltet", hiddenNear && "⚠ ausgeblendete Zone nah"].filter(Boolean).join(" · ");

  return (
    <StepCard step={2} title="Zonen" line={line} tone={(autark && stale) || hiddenNear ? "warn" : "neutral"} info={zonesInfo} usageId="zones">
      <p className="text-[11px] text-text-faint">
        {autark ? "Zonen aus AutarkTrade" : ownZones.length > 0 ? "Deine Zonen" : "Nexus-Keylevels"} · Stop hinter der Zone
      </p>
      <LiqLine dir="↑" target={liq.above} />
      {price === null || (above.length === 0 && below.length === 0) ? (
        <p className="text-xs text-text-faint">Keine Zonen oder kein Live-Kurs verfügbar.</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {[...above].reverse().map((z, i) => (
            <ZoneBox
              key={`a${z.price}`}
              zone={z}
              suggestion={i === above.length - 1 ? longS : undefined}
              stopPct={longStop}
              history={zoneHistories[zoneKey(z.low, z.high)]}
            />
          ))}
          <div className="flex items-center gap-2 text-[11px] text-accent">
            <span className="h-px flex-1 bg-accent/50" />
            <span className="font-mono tabular">Kurs {fmt(price)}</span>
            <span className="h-px flex-1 bg-accent/50" />
          </div>
          {zoneWatches
            .filter((w) => isAtZone({ price: w.low, low: w.low, high: w.high }, price))
            .map((w) => (
              <ZoneWatchBox key={w.key} watch={w} />
            ))}
          {below.map((z, i) => (
            <ZoneBox
              key={`b${z.price}`}
              zone={z}
              suggestion={i === 0 ? shortS : undefined}
              stopPct={shortStop}
              history={zoneHistories[zoneKey(z.low, z.high)]}
            />
          ))}
        </div>
      )}
      <LiqLine dir="↓" target={liq.below} />
      <HiddenZonesSection zones={hiddenZones} price={price} histories={hiddenZoneHistories} />
      <OwnZonesEditor
        ownZones={ownZones}
        nexusLevels={nexusLevels}
        price={price}
        autark={autark}
        sync={autarkSync ? { ...autarkSync, lastSyncAt } : null}
        stale={stale}
        suggestions={zoneSuggestions}
      />
    </StepCard>
  );
}
