"use client";

import type {
  CvdDeltaStrength,
  CvdFootprintData,
  GussSignalData,
  GussVariantData,
  VwapVectorData,
  VwapEmaFan,
} from "@/lib/tradingIndicatorsContext";
import PanelInfo from "@/components/PanelInfo";
import { cvdFootprintInfo, gussSignalInfo, vwapVectorInfo } from "@/lib/panelInfo";
import { footprintNotes, type FootprintNote, type FootprintQuarterView } from "@/lib/footprintView";
import { DELTA_LEVEL_LABEL, type DeltaReading, type DeltaStrengthLevel } from "@/lib/deltaStrength";

// UI-Karten fuer Tobys eigene Trading-Indikatoren (GUSS/VWAP-Vector/CVD --
// Umsetzungsplan "Exakte Faktoren"). Ausgelagert aus LernenDashboard.tsx
// (bereits 800+ Zeilen), gleicher Anzeige-Stil wie MeinSystemLiveValues
// dort (flex justify-between-Zeilen, Farbcodierung).

function formatPrice(value: number | null): string {
  return value === null ? "—" : value.toFixed(0);
}

function triStateBadge(value: boolean | null, trueLabel: string, falseLabel: string): { text: string; className: string } {
  if (value === null) return { text: "—", className: "text-text-faint" };
  return value
    ? { text: trueLabel, className: "text-up" }
    : { text: falseLabel, className: "text-down" };
}

function GussVariantRow({ variant }: { variant: GussVariantData }) {
  const touched = triStateBadge(variant.pullbackTouchedEma, "berührt", "nicht berührt");
  const clean = triStateBadge(variant.pullbackClean, "sauber", "gestört");
  const trendLabel =
    variant.trendDirection === "up" ? "Aufwärts" : variant.trendDirection === "down" ? "Abwärts" : "—";

  return (
    <div className="rounded-md border border-border/60 p-2 space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-text-faint">EMA{variant.emaPeriod}</span>
        <span className="text-text">
          {formatPrice(variant.emaValue)} · Trend {trendLabel}
        </span>
      </div>
      <div className="flex items-center justify-between text-xs">
        <span className="text-text-faint">Pullback</span>
        <span>
          <span className={touched.className}>{touched.text}</span>
          {" / "}
          <span className={clean.className}>{clean.text}</span>
        </span>
      </div>
      <div className="flex items-center justify-between text-xs">
        <span className="text-text-faint">GUSS aktiv</span>
        <span
          className={
            variant.active === null
              ? "text-text-faint"
              : variant.active
                ? "text-up font-medium"
                : "text-text-muted"
          }
        >
          {variant.active === null ? "—" : variant.active ? "✓ Ja" : "Nein"}
        </span>
      </div>
    </div>
  );
}

export function GussSignalCard({ data }: { data: GussSignalData }) {
  const regimeSuppressed = data.regimeAllowsGuss === false;

  return (
    <div
      className={`rounded-lg border border-border bg-surface-raised p-3 space-y-2 ${
        regimeSuppressed ? "opacity-60" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <p className="text-xs font-medium text-text-muted">
            GUSS-Signal ({data.interval}){data.dataAsOf && <span className="text-text-faint"> · Stand Kerzen</span>}
          </p>
          <PanelInfo title="GUSS-Signal" content={gussSignalInfo} />
        </div>
        <span className="text-xs text-text-faint">Preis {formatPrice(data.closePrice)}</span>
      </div>

      {data.regimeAllowsGuss === null && (
        <p className="text-xs text-text-faint">Kein Regime-Wert verfügbar — GUSS-Anwendbarkeit unbekannt.</p>
      )}
      {regimeSuppressed && (
        <p className="text-xs text-down">
          Nexus stuft den Markt aktuell als Seitwärts/kein klares Regime ein — GUSS nicht anwendbar.
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-start">
        {data.variants.map((variant) => (
          <GussVariantRow key={variant.emaPeriod} variant={variant} />
        ))}
      </div>
    </div>
  );
}

function VwapRow({ label, value, anchorUtc }: { label: string; value: number | null; anchorUtc?: string | null }) {
  return (
    <div className="flex items-center justify-between text-xs">
      <span className="text-text-faint">
        {label}
        {anchorUtc && (
          <span className="text-text-faint/70">
            {" "}
            (seit {new Date(anchorUtc).toLocaleDateString("de-CH", { day: "2-digit", month: "2-digit" })})
          </span>
        )}
      </span>
      <span className="text-text">{formatPrice(value)}</span>
    </div>
  );
}

function EmaFanRow({ fan }: { fan: VwapEmaFan }) {
  return (
    <div className="flex items-center justify-between text-xs">
      <span className="text-text-faint">EMA-Fächer ({fan.interval})</span>
      <span className="text-text">
        {formatPrice(fan.ema20)} / {formatPrice(fan.ema50)} / {formatPrice(fan.ema100)} / {formatPrice(fan.ema200)} /{" "}
        {formatPrice(fan.ema800)}
      </span>
    </div>
  );
}

export function VwapVectorCard({ data }: { data: VwapVectorData }) {
  return (
    <div className="rounded-lg border border-border bg-surface-raised p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <p className="text-xs font-medium text-text-muted">VWAP-Vector (1H)</p>
          <PanelInfo title="VWAP-Vector" content={vwapVectorInfo} />
        </div>
        <span className="text-xs text-text-faint">Preis {formatPrice(data.currentPrice)}</span>
      </div>

      <div className="space-y-1">
        <VwapRow label="Wochen-VWAP" value={data.weeklyVwap} anchorUtc={data.weeklyAnchorUtc} />
        <VwapRow label="Monats-VWAP" value={data.monthlyVwap} anchorUtc={data.monthlyAnchorUtc} />
        <VwapRow label="Swing-Hoch-VWAP" value={data.swingHighVwap} anchorUtc={data.swingHighAnchorUtc} />
        <VwapRow label="Swing-Tief-VWAP" value={data.swingLowVwap} anchorUtc={data.swingLowAnchorUtc} />
      </div>

      <div className="space-y-1 pt-1 border-t border-border/60">
        {data.emaFans.map((fan) => (
          <EmaFanRow key={fan.interval} fan={fan} />
        ))}
      </div>

      {data.fibLevels && (
        <div className="space-y-1 pt-1 border-t border-border/60">
          <p className="text-[10px] uppercase tracking-[0.12em] text-text-faint">Fibonacci-Retracement</p>
          {data.fibLevels.map((level) => (
            <div key={level.ratio} className="flex items-center justify-between text-xs">
              <span className="text-text-faint">{(level.ratio * 100).toFixed(1)}%</span>
              <span className="text-text">{formatPrice(level.price)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function formatDelta(value: number | null): string {
  if (value === null) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}`;
}

const CVD_TREND_LABEL: Record<"rising" | "falling" | "flat", string> = {
  rising: "steigend",
  falling: "fallend",
  flat: "seitwärts",
};

const CVD_TREND_CLASS: Record<"rising" | "falling" | "flat", string> = {
  rising: "text-up",
  falling: "text-down",
  flat: "text-text-faint",
};

const DELTA_LEVEL_CLASS: Record<DeltaStrengthLevel, string> = {
  quiet: "text-text-faint",
  normal: "text-text-muted",
  clear: "text-text",
  strong: "text-accent",
  extreme: "text-accent font-medium",
};

function formatDeltaPct(value: number): string {
  return `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(1)} %`;
}

// Feste Zeitzone (Tobys Chart-Zeit), damit Server- und Browser-Render gleich
// aussehen (sonst Hydration-Abweichung bei Uhrzeiten).
const CHART_TIME_ZONE = "Europe/Zurich";

function chartTime(iso: string, withDate: boolean): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("de-CH", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: CHART_TIME_ZONE });
  return withDate
    ? `${d.toLocaleDateString("de-CH", { day: "2-digit", month: "2-digit", timeZone: CHART_TIME_ZONE })} ${time}`
    : time;
}

function DeltaReadingRow({ label, reading, suffix, volumeHint }: { label: string; reading: DeltaReading; suffix?: string; volumeHint?: boolean }) {
  const up = reading.deltaPct >= 0;
  return (
    <div className="flex items-center justify-between gap-2 text-xs">
      <span className="text-text-faint tabular">
        {label}
        {suffix ? <span className="text-text-faint"> {suffix}</span> : null}
      </span>
      <span className="flex items-center gap-2 tabular">
        {volumeHint && reading.volumeRatio >= 3 && (
          <span className="text-accent" title="Volumen als Vielfaches des Medians dieser Zeiteinheit">
            Vol {reading.volumeRatio.toFixed(0)}×
          </span>
        )}
        <span className={up ? "text-up" : "text-down"}>{formatDeltaPct(reading.deltaPct)}</span>
        <span className={`w-20 text-right ${DELTA_LEVEL_CLASS[reading.level]}`}>
          {DELTA_LEVEL_LABEL[reading.level]} · P{Math.round(reading.rank)}
        </span>
      </span>
    </div>
  );
}

function DeltaStrengthBlock({ strength }: { strength: CvdDeltaStrength }) {
  const fourHour = strength.fourHour;
  const running = strength.fourHourRunning;
  const share = fourHour?.concentration ? Math.round(fourHour.concentration.share * 100) : null;
  return (
    <div className="pt-2 border-t border-border space-y-1.5">
      <p className="text-[11px] uppercase tracking-[0.12em] text-text-faint">Delta-Stärke (Perzentil je Zeiteinheit)</p>
      {strength.quarters.length > 0 && (
        <div className="space-y-1.5 pb-1.5">
          {strength.quarters.map((q) => (
            <DeltaReadingRow
              key={q.openTime}
              label={`15m ${chartTime(q.openTime, false)}`}
              reading={q}
              suffix={q.complete ? undefined : "(läuft)"}
              volumeHint
            />
          ))}
        </div>
      )}
      {strength.hours.map((h) => (
        <DeltaReadingRow key={h.openTime} label={`1h ${chartTime(h.openTime, false)}`} reading={h} suffix={h.complete ? undefined : "(läuft)"} />
      ))}
      {fourHour && <DeltaReadingRow label={`4h ${chartTime(fourHour.openTime, true)}`} reading={fourHour} />}
      {running && (
        <DeltaReadingRow label={`4h ${chartTime(running.openTime, true)}`} reading={running} suffix={`(läuft, ${running.hoursSoFar}/4 h)`} />
      )}
      {fourHour?.concentration && share !== null && (
        <p className="text-xs text-text-muted leading-relaxed">
          {share >= 100 ? "Das gesamte Delta" : `${share} % des Deltas`} der 4h-Kerze {chartTime(fourHour.openTime, false)} entstand in der Stunde ab{" "}
          {chartTime(fourHour.concentration.openTime, false)}
          {share >= 60 ? " – ein einzelner Stoss, kein breiter Aufbau." : "."}
        </p>
      )}
      <p className="text-[11px] text-text-faint leading-relaxed">
        P75 heisst: nur jede vierte Kerze dieser Zeiteinheit hat ein grösseres Delta. Bei 15m zuerst das Volumen lesen (Vol 5× = das Fünffache des Medians), Prozent täuscht bei kleinem Volumen. Beschreibt, wie selten ein Wert ist, nicht, was danach passiert.
      </p>
    </div>
  );
}

const NOTE_CLASS: Record<FootprintNote["tone"], string> = {
  up: "text-up",
  down: "text-down",
  warn: "text-accent",
  muted: "text-text-faint",
};

function FootprintBlock({ quarters }: { quarters: FootprintQuarterView[] }) {
  const shown = quarters.filter((q) => q.truncated || footprintNotes(q).length > 0);
  return (
    <div className="pt-2 border-t border-border space-y-1.5">
      <p className="text-[11px] uppercase tracking-[0.12em] text-text-faint">Footprint (15m, aus Einzeltrades)</p>
      {shown.length === 0 ? (
        <p className="text-xs text-text-muted">In den letzten {quarters.length} Viertelstunden nichts Auffälliges (keine gestapelten Imbalances, kein POC im Docht).</p>
      ) : (
        shown.map((q) => (
          <div key={q.openTime} className="text-xs">
            <span className="text-text-faint tabular">{chartTime(q.openTime, false)}</span>
            {q.deltaPct !== null && !q.truncated ? (
              <span className={`tabular ml-2 ${q.deltaPct >= 0 ? "text-up" : "text-down"}`}>{formatDeltaPct(q.deltaPct)}</span>
            ) : null}
            <ul className="mt-0.5 space-y-0.5">
              {footprintNotes(q).map((n) => (
                <li key={n.text} className={NOTE_CLASS[n.tone]}>
                  {n.text}
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
      <p className="text-[11px] text-text-faint leading-relaxed">
        Nur Markierungen, kein Signal: gestapelt = drei Zeilen in Folge mit Faktor 3 (diagonal). Ob Käufer oder Verkäufer wirklich aufgesogen wurden, zeigt erst die Folgekerze.
      </p>
    </div>
  );
}

export function CvdFootprintCard({ data }: { data: CvdFootprintData }) {
  return (
    <div className="rounded-lg border border-border bg-surface-raised p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <p className="text-xs font-medium text-text-muted">CVD-Footprint ({data.higherTf})</p>
          <PanelInfo title="CVD-Footprint" content={cvdFootprintInfo} />
        </div>
      </div>

      <div className="flex items-center justify-between text-xs">
        <span className="text-text-faint">Delta (letzte Kerze)</span>
        <span className={data.latestDelta === null ? "text-text-faint" : data.latestDelta >= 0 ? "text-up" : "text-down"}>
          {formatDelta(data.latestDelta)}
        </span>
      </div>
      <div className="flex items-center justify-between text-xs">
        <span className="text-text-faint">Kumulativ (Fenster)</span>
        <span className={data.latestCumulative === null ? "text-text-faint" : data.latestCumulative >= 0 ? "text-up" : "text-down"}>
          {formatDelta(data.latestCumulative)}
        </span>
      </div>
      <div className="flex items-center justify-between text-xs">
        <span className="text-text-faint">Trend</span>
        <span className={data.trend === null ? "text-text-faint" : CVD_TREND_CLASS[data.trend]}>
          {data.trend === null ? "—" : CVD_TREND_LABEL[data.trend]}
        </span>
      </div>

      {data.divergence && (
        <div
          className={`rounded-md border p-2 text-xs ${
            data.divergence.type === "bearish" ? "border-down/40 bg-down/10 text-down" : "border-up/40 bg-up/10 text-up"
          }`}
        >
          {data.divergence.type === "bearish" ? "Bärische" : "Bullische"} CVD-Divergenz seit{" "}
          {new Date(data.divergence.atOpenTime).toLocaleDateString("de-CH", { day: "2-digit", month: "2-digit" })} —
          Interpretationshilfe, kein Handelssignal.
        </div>
      )}

      {data.strength && <DeltaStrengthBlock strength={data.strength} />}
      {data.footprint && <FootprintBlock quarters={data.footprint} />}
    </div>
  );
}
