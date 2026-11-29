"use client";

import { useEffect, useState } from "react";
import PanelInfo from "@/components/PanelInfo";
import { Pille, type PillenTon } from "@/components/basis";
import { useLivePriceData } from "@/components/LivePriceDataProvider";
import {
  POWER_LAW_CYCLE_POINTS,
  POWER_LAW_OVERHEATED_MULT,
  POWER_LAW_SUPPORT_MULT,
  POWER_LAW_ZONES,
  computePowerLaw,
  powerLawDays,
  powerLawFairValue,
  type PowerLawZoneKey,
} from "@/lib/powerLaw";

// Power-Law-Abschnitt der Zyklus-Kachel. Preis: der Live-Preis aus
// LivePriceDataProvider (kein zusaetzlicher Abruf); faellt er aus, der
// letzte Tagesschluss, den buildCycleIndicators() serverseitig mitliefert.
// Sparplan-Grundbetrag nur lokal (localStorage), wie BuecherPanel.

const STORAGE_KEY = "nexus.powerLaw.sparplanBase";
const DEFAULT_BASE = 100;

const INFO = [
  "Was das ist: das Bitcoin Power Law (nach Giovanni Santostasi). Fair Value = 1,0117·10⁻¹⁷ × t^5,82, t = Tage seit dem Genesis-Block (3.1.2009). Auf einem Log-Log-Chart liegt die ganze Preisgeschichte nahe an dieser Geraden.",
  "Boden 0,42×: das tiefste Zyklus-Tief bisher (Nov. 2022). Ueberhitzt ab 2×: fruehere Blasen-Hochs lagen bei 3–22×, 2024/25 nur noch bei ~1,15×.",
  "Sparplan: Grundbetrag × Faktor der aktuellen Zone (3× / 2× / 1× / 0,5× / 0×).",
  "Kurven-Fit an vergangene Kurse, kein Naturgesetz. Die Parameter verschieben sich je nach Fit-Zeitraum, und das Modell kann brechen. Orientierung, kein Handelssignal, keine Anlageberatung.",
].join("\n\n");

const ZONE_TON: Record<PowerLawZoneKey, PillenTon> = {
  "sehr-guenstig": "gut",
  guenstig: "gut",
  fair: "ruhig",
  erhoeht: "warnung",
  ueberhitzt: "risiko",
};

const ZONE_COLOR: Record<PowerLawZoneKey, string> = {
  "sehr-guenstig": "var(--up)",
  guenstig: "color-mix(in srgb, var(--up) 55%, var(--text-faint))",
  fair: "var(--text-faint)",
  erhoeht: "var(--warn)",
  ueberhitzt: "var(--down)",
};

const usd = (v: number) => `$${Math.round(v).toLocaleString("de-CH")}`;
const chf = (v: number) => `${Math.round(v).toLocaleString("de-CH")} CHF`;
const mult = (v: number) => `${v.toLocaleString("de-CH", { maximumFractionDigits: 2 })}×`;

// Skala log-skaliert zwischen 0,25× und 4×.
const SC_LO = Math.log(0.25);
const SC_HI = Math.log(4);
const scalePos = (r: number) => Math.min(100, Math.max(0, ((Math.log(r) - SC_LO) / (SC_HI - SC_LO)) * 100));

function parseAmount(s: string): number | null {
  const v = parseFloat(s.replace(/[’'\s]/g, "").replace(",", "."));
  return Number.isFinite(v) && v >= 0 ? v : null;
}

export interface PowerLawFallback {
  price: number;
  asOf: string;
}

export default function PowerLawSection({ fallback }: { fallback: PowerLawFallback | null }) {
  const { latest } = useLivePriceData();
  const [baseInput, setBaseInput] = useState(String(DEFAULT_BASE));

  useEffect(() => {
    queueMicrotask(() => {
      try {
        const saved = window.localStorage.getItem(STORAGE_KEY);
        if (saved !== null) setBaseInput(saved);
      } catch {
        // localStorage kann in privaten Modi fehlschlagen -- dann Standardbetrag.
      }
    });
  }, []);

  function updateBase(value: string) {
    setBaseInput(value);
    try {
      window.localStorage.setItem(STORAGE_KEY, value);
    } catch {
      // s.o.
    }
  }

  const live = latest?.last_price && latest.timestamp_utc
    ? { price: latest.last_price, asOf: latest.timestamp_utc, source: "Live-Preis" }
    : null;
  const input = live ?? (fallback ? { ...fallback, source: "letzter Tagesschluss" } : null);
  const result = input ? computePowerLaw(input.price, Date.parse(input.asOf)) : null;
  const base = parseAmount(baseInput) ?? 0;

  return (
    <div className="space-y-3">
      <span className="flex items-center gap-1.5">
        <p className="text-sm font-medium text-text">Power Law</p>
        <PanelInfo title="Bitcoin Power Law" content={INFO} />
      </span>

      {!result ? (
        <p className="text-xs text-text-faint">Kein aktueller BTC-Preis verfuegbar.</p>
      ) : (
        <>
          <div className="flex items-end justify-between gap-3 flex-wrap">
            <div>
              <p className="text-2xl font-semibold text-text font-mono tabular-nums leading-none">
                {result.ratio.toLocaleString("de-CH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                <span className="text-sm text-text-faint ml-1">× Fair Value</span>
              </p>
              <p className="text-xs text-text-muted mt-1">
                {usd(result.price)} ({input!.source}) ·{" "}
                {result.deviationPct >= 0
                  ? `${Math.round(result.deviationPct)} % darueber`
                  : `${Math.round(-result.deviationPct)} % darunter`}
              </p>
            </div>
            <Pille ton={ZONE_TON[result.zone.key]}>{result.zone.label}</Pille>
          </div>

          <ZoneScale ratio={result.ratio} />

          <div className="grid grid-cols-3 gap-2 text-xs">
            <Level label={`Boden ${mult(POWER_LAW_SUPPORT_MULT)}`} value={usd(result.support)} />
            <Level label="Fair Value" value={usd(result.fairValue)} accent />
            <Level label={`Überhitzt ${mult(POWER_LAW_OVERHEATED_MULT)}`} value={usd(result.overheated)} />
          </div>

          <div className="space-y-1 text-xs">
            <label htmlFor="power-law-base" className="block text-text-faint">Sparplan diesen Monat (Grundbetrag in CHF × Zonen-Faktor)</label>
            <div className="flex items-center gap-2 flex-wrap">
            <input
              id="power-law-base"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={baseInput}
              onChange={(e) => updateBase(e.target.value)}
              className="w-20 rounded-[var(--radius-feld)] border border-border bg-bg px-2 py-1 font-mono text-text tabular-nums focus-visible:outline-2 focus-visible:outline-accent"
            />
            <span className="text-text-faint">CHF × {mult(result.zone.factor)} =</span>
            <span className="text-sm font-semibold text-text font-mono tabular-nums">
              {chf(base * result.zone.factor)}
            </span>
            </div>
          </div>

          <details className="group text-xs">
            <summary className="cursor-pointer text-text-muted hover:text-text select-none">
              Log-Log-Chart und Zonen
            </summary>
            <div className="mt-3 space-y-3">
              <PowerLawChart price={result.price} timeMs={Date.parse(result.asOf)} />
              <table className="w-full">
                <tbody>
                  {POWER_LAW_ZONES.map((z) => {
                    const active = z.key === result.zone.key;
                    return (
                      <tr key={z.key} className={`border-b border-border ${active ? "text-text font-medium" : "text-text-faint"}`}>
                        <td className="py-1">
                          <span className="inline-block w-2 h-2 rounded-full mr-1.5 align-middle" style={{ background: ZONE_COLOR[z.key] }} />
                          {z.label}
                        </td>
                        <td className="py-1">{z.range}</td>
                        <td className="py-1 text-right font-mono tabular-nums whitespace-nowrap">{mult(z.factor)}</td>
                        <td className="py-1 text-right font-mono tabular-nums whitespace-nowrap">{chf(base * z.factor)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="text-text-faint">
                Die Fair-Value-Linie steigt aktuell um ca. {Math.round(result.annualGrowthPct)} % pro Jahr (Tendenz sinkend).
              </p>
            </div>
          </details>
        </>
      )}
    </div>
  );
}

function Level({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="text-text-faint truncate">{label}</p>
      <p className={`font-mono tabular-nums ${accent ? "text-accent" : "text-text"}`}>{value}</p>
    </div>
  );
}

function ZoneScale({ ratio }: { ratio: number }) {
  const bounds = [0.25, 0.5, 0.8, 1.2, 2, 4];
  return (
    <div className="pt-1">
      <div className="relative">
        <div className="flex h-2 rounded-full overflow-hidden">
          {POWER_LAW_ZONES.map((z, i) => (
            <span
              key={z.key}
              style={{ flex: `0 0 ${scalePos(bounds[i + 1]) - scalePos(bounds[i])}%`, background: ZONE_COLOR[z.key] }}
            />
          ))}
        </div>
        <span
          aria-hidden
          className="absolute -top-1 h-4 w-1 -ml-0.5 rounded-sm bg-text"
          style={{ left: `${scalePos(ratio)}%` }}
        />
      </div>
      <div className="relative h-4 mt-1 text-[10px] text-text-faint font-mono">
        {[0.5, 0.8, 1.2, 2].map((b) => (
          <span key={b} className="absolute -translate-x-1/2" style={{ left: `${scalePos(b)}%` }}>
            {mult(b)}
          </span>
        ))}
      </div>
    </div>
  );
}

// Kleiner Log-Log-Chart 2010–2032: Fair Value, Band 0,42×–2×, Zyklus-Punkte, aktueller Preis.
function PowerLawChart({ price, timeMs }: { price: number; timeMs: number }) {
  const W = 340, H = 250, L = 44, R = 16, T = 8, B = 22;
  const x0 = powerLawDays(Date.UTC(2010, 6, 1));
  const x1 = powerLawDays(Date.UTC(2032, 0, 1));
  const y0 = 0.01, y1 = 3e6;
  const [lx0, lx1, ly0, ly1] = [Math.log10(x0), Math.log10(x1), Math.log10(y0), Math.log10(y1)];
  const X = (d: number) => L + ((Math.log10(d) - lx0) / (lx1 - lx0)) * (W - L - R);
  const Y = (p: number) => T + ((ly1 - Math.log10(Math.min(y1, Math.max(y0, p)))) / (ly1 - ly0)) * (H - T - B);
  const fairAtDays = (d: number) => powerLawFairValue(Date.UTC(2009, 0, 3) + d * 86_400_000) ?? y0;
  // Im Log-Log-Raum sind die Linien Geraden; Clipping an y1 braucht trotzdem Zwischenpunkte.
  const line = (m: number) =>
    Array.from({ length: 31 }, (_, i) => {
      const d = Math.pow(10, lx0 + ((lx1 - lx0) * i) / 30);
      return [X(d), Y(fairAtDays(d) * m)] as const;
    });
  const pts = (arr: readonly (readonly [number, number])[]) => arr.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const sup = line(POWER_LAW_SUPPORT_MULT), top = line(POWER_LAW_OVERHEATED_MULT), mid = line(1);
  const yTicks = [0.01, 1, 100, 1e4, 1e6];
  const yLabel = (p: number) => (p >= 1e6 ? "1 Mio" : p >= 1e3 ? `${p / 1e3}k` : String(p).replace(".", ","));
  const years = [2011, 2013, 2017, 2024, 2030];
  const cd = powerLawDays(timeMs);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-[520px] h-auto" role="img" aria-label="Log-Log-Chart des Bitcoin Power Law">
      {yTicks.map((p) => (
        <g key={p}>
          <line x1={L} x2={W - R} y1={Y(p)} y2={Y(p)} stroke="var(--border)" strokeWidth={1} />
          <text x={L - 4} y={Y(p) + 3} textAnchor="end" fontSize={9} fill="var(--text-faint)" fontFamily="var(--font-mono)">
            {yLabel(p)} $
          </text>
        </g>
      ))}
      {years.map((yr) => {
        const x = X(powerLawDays(Date.UTC(yr, 0, 1)));
        return (
          <g key={yr}>
            <line x1={x} x2={x} y1={T} y2={H - B} stroke="var(--border)" strokeWidth={1} />
            <text x={x} y={H - B + 13} textAnchor="middle" fontSize={9} fill="var(--text-faint)" fontFamily="var(--font-mono)">
              {yr}
            </text>
          </g>
        );
      })}
      <polygon points={`${pts(sup)} ${pts([...top].reverse())}`} fill="color-mix(in srgb, var(--accent) 10%, transparent)" />
      <polyline points={pts(sup)} fill="none" stroke="var(--up)" strokeWidth={1.2} strokeDasharray="4 3" />
      <polyline points={pts(top)} fill="none" stroke="var(--down)" strokeWidth={1.2} strokeDasharray="4 3" />
      <polyline points={pts(mid)} fill="none" stroke="var(--accent)" strokeWidth={2} />
      {POWER_LAW_CYCLE_POINTS.map((c) => (
        <circle key={c.date} cx={X(powerLawDays(Date.parse(`${c.date}T00:00:00Z`)))} cy={Y(c.price)} r={2.5} fill="var(--text-muted)">
          <title>{`${c.date}: ${usd(c.price)}`}</title>
        </circle>
      ))}
      {cd >= x0 && cd <= x1 && (
        <>
          <circle cx={X(cd)} cy={Y(price)} r={7} fill="var(--warn)" opacity={0.25} />
          <circle cx={X(cd)} cy={Y(price)} r={4} fill="var(--warn)" stroke="var(--surface)" strokeWidth={1.5} />
        </>
      )}
      <rect x={L} y={T} width={W - L - R} height={H - T - B} fill="none" stroke="var(--border)" />
      <g fontSize={9} fontFamily="var(--font-mono)">
        <text x={L + 6} y={T + 12} fill="var(--accent)">Fair Value</text>
        <text x={L + 6} y={T + 23} fill="var(--up)">Boden 0,42×</text>
        <text x={L + 6} y={T + 34} fill="var(--down)">2×</text>
        <text x={L + 6} y={T + 45} fill="var(--warn)">● heute</text>
      </g>
    </svg>
  );
}
