"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useLivePriceData } from "@/components/LivePriceDataProvider";
import { useDashboardPoll } from "@/components/DashboardPollProvider";
import { useSpotPerpSummary } from "@/components/SpotPerpFlowPanel";
import PanelInfo from "@/components/PanelInfo";
import { supabase } from "@/lib/supabase";
import { deriveMarketContext } from "@/lib/marketContext";
import { fundingPctPer8h } from "@/lib/fundingLevels";
import { summarizePositioning } from "@/lib/positioning";
import { nearestLiquidationTargets } from "@/lib/zones";
import { economicEventMarkMs } from "@/lib/economicCalendar";
import { logUsage } from "@/lib/tileUsage";
import { lageInfo } from "@/lib/panelInfo";
import { getTimeframe, type TimeframeId } from "@/lib/timeframes";
import { setVisibleInterval } from "@/lib/visibleInterval";
import {
  driverRow,
  etfDateText,
  isUsWeekend,
  leverageRow,
  macroRow,
  overallSentence,
  usInvestorsRow,
  usdtRow,
  type LageRow,
  type Light,
} from "@/lib/lageOverview";
import type { EconomicCalendarEvent, EtfFlowDay, MarketState, SpotPressurePoint } from "@/lib/types";
import { hourlySpotNet, spotTurn, SPOT_HOURS, type SpotHourBar } from "@/lib/spotHourly";
import { alignOiBars, oiNote, type OiHourBar, type OiHourRow } from "@/lib/oiHourly";
import type { EconomicEventResult } from "@/lib/economicEventResult";
import type { PremiumSummary } from "@/lib/coinbasePremium";
import Link from "next/link";
import { MACRO_DATA_DAY_KEYS, MACRO_EVENT_GUIDE } from "@/lib/macroGuide";
import { expectationLine, rateCourse, rateCourseLine, type FedRateChange, type RateCourse } from "@/lib/rateCourse";

// Reiter "Lage" (Toby 15.11.2026): vier Fragen (09.12. plus Stablecoins), je eine Zeile mit Ampel,
// darueber ein Satz Gesamtlage. Keine Diagramme auf dem Startbildschirm;
// die bisherigen Kacheln stecken als Details unter der jeweiligen Frage.

const LIGHT_DOT: Record<Light, string> = { up: "bg-up", down: "bg-down", warn: "bg-warn", neutral: "bg-text-faint" };
const LIGHT_TEXT: Record<Light, string> = { up: "text-up", down: "text-down", warn: "text-warn", neutral: "text-text" };
const ETF_DAYS = 5;
const PREMIUM_REFRESH_MS = 5 * 60_000;
const SPOT_REFRESH_MS = 5 * 60_000;
const CLOCK_MS = 60_000;
const MACRO_KEYS = MACRO_DATA_DAY_KEYS;
const BIAS_TEXT = { bullish: "bullisch", bearish: "bärisch", neutral: "neutral" } as const;
const BIAS_CLASS = { bullish: "text-up", bearish: "text-down", neutral: "text-text-muted" } as const;

const dateCh = (ms: number) =>
  new Intl.DateTimeFormat("de-CH", { timeZone: "Europe/Zurich", day: "numeric", month: "numeric" }).format(ms);
const timeCh = (ms: number) =>
  new Intl.DateTimeFormat("de-CH", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);

/** Aufklapper "US-Makro": naechster Termin mit Erklaerung, letzte Einordnung, naechste Termine. */
function MacroDetail({
  upcoming,
  lastResult,
  lastLabel,
  lastFomc,
  rate,
  nowMs,
}: {
  upcoming: { label: string; key: string; ms: number }[];
  lastResult: EconomicEventResult | null;
  lastLabel: string | null;
  /** Letzter Fed-Entscheid, bleibt bis zum naechsten FOMC stehen. */
  lastFomc: EconomicEventResult | null;
  rate: RateCourse | null;
  nowMs: number | null;
}) {
  const next = upcoming[0];
  const guide = next ? MACRO_EVENT_GUIDE[next.key] : undefined;
  const hours = next && nowMs !== null ? (next.ms - nowMs) / 3_600_000 : null;
  return (
    <div className="space-y-2.5 rounded-md border border-border bg-surface-raised p-3 text-sm">
      {rate && (
        <div className="space-y-0.5 border-b border-border/60 pb-2 text-xs">
          <p className="text-sm">
            <span className="font-medium text-text">Zinskurs: {rate.short}</span>{" "}
            <span className={LIGHT_TEXT[rate.light]}>→ {rate.effect}</span>
          </p>
          <p className="text-text-muted">{rateCourseLine(rate, (d) => dateCh(Date.parse(d)))}</p>
          {expectationLine(rate) && <p className="text-text-muted">{expectationLine(rate)}</p>}
          {lastFomc && lastFomc.event_key !== lastResult?.event_key && (
            <p className="text-text-muted">
              Fed {dateCh(Date.parse(lastFomc.event_date))}: {lastFomc.summary}
            </p>
          )}
        </div>
      )}
      {next && guide ? (
        <div className="space-y-1.5">
          <p className="flex items-baseline justify-between gap-2">
            <span className="font-medium text-text">
              {guide.short} · {guide.name}
            </span>
            <span className={`shrink-0 font-mono text-xs ${hours !== null && hours <= 24 ? "text-warn" : "text-text-faint"}`}>
              {dateCh(next.ms)} {timeCh(next.ms)}
            </span>
          </p>
          <dl className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs">
            <dt className="text-text-faint">Misst</dt>
            <dd className="text-text">{guide.measures}</dd>
            <dt className="text-text-faint">Wirkung</dt>
            <dd className="text-text">{guide.effect}</dd>
            <dt className="text-text-faint">Regeln</dt>
            <dd className="text-text">{guide.rules}</dd>
          </dl>
        </div>
      ) : (
        <p className="text-xs text-text-faint">Kein Termin im Kalender.</p>
      )}
      {lastResult && (
        <p className="border-t border-border/60 pt-2 text-xs text-text-muted">
          Zuletzt {lastLabel} {dateCh(Date.parse(lastResult.event_date))}:{" "}
          <span className={BIAS_CLASS[lastResult.bias]}>{BIAS_TEXT[lastResult.bias]}</span> · {lastResult.summary}
        </p>
      )}
      {upcoming.length > 1 && (
        <ul className="space-y-0.5 border-t border-border/60 pt-2 text-xs text-text-muted">
          {upcoming.slice(1, 4).map((u) => (
            <li key={`${u.key}${u.ms}`} className="flex justify-between gap-2">
              <span>{MACRO_EVENT_GUIDE[u.key]?.short ?? u.label}</span>
              <span className="font-mono">
                {dateCh(u.ms)} {timeCh(u.ms)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <Link href="/lernen" className="inline-block text-xs text-accent">
        Alles zu Makro-Daten unter Lernen →
      </Link>
    </div>
  );
}

interface HourBarItem {
  startMs: number;
  value: number | null;
  complete: boolean;
}

/** Eine Zeile Stundenbalken um eine Mittellinie; Hoehe = Staerke, Farbe = Richtung. */
function HourBarRow({
  items,
  label,
  floor,
  posClass,
  negClass,
  unit,
  digits,
}: {
  items: HourBarItem[];
  label: string;
  floor: number;
  posClass: string;
  negClass: string;
  unit: string;
  digits: number;
}) {
  const max = Math.max(floor, ...items.map((b) => Math.abs(b.value ?? 0)));
  const hour = (ms: number) => new Date(ms).toLocaleTimeString("de-CH", { hour: "2-digit", timeZone: "Europe/Zurich" });
  return (
    <span className="flex items-center gap-2">
      <span className="w-7 shrink-0 text-[10px] text-text-faint">{label}</span>
      <span className="flex h-10 flex-1 items-center gap-[3px]">
        {items.map((b) => {
          const v = b.value;
          const h = v === null ? 0 : Math.max(2, (Math.abs(v) / max) * 18);
          const bar = (cls: string) => (
            <span className={`w-full rounded-sm ${cls} ${b.complete ? "" : "opacity-50"}`} style={{ height: h }} />
          );
          return (
            <span
              key={b.startMs}
              title={`${hour(b.startMs)}: ${v === null ? "keine Daten" : `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(digits)} ${unit}`}${b.complete ? "" : " (läuft)"}`}
              className="flex h-full flex-1 flex-col justify-center"
            >
              <span className="flex h-1/2 items-end">{v !== null && v >= 0 && bar(posClass)}</span>
              <span className="flex h-1/2 items-start border-t border-border/60">{v !== null && v < 0 && bar(negClass)}</span>
            </span>
          );
        })}
      </span>
    </span>
  );
}

/**
 * 12 Stundenbalken: oben Spot-Druck (gruen kauft, rot verkauft), darunter
 * OI (blau Hebel rein, grau Hebel raus), dieselben Stunden untereinander.
 */
function SpotHourBars({ bars, oi }: { bars: SpotHourBar[]; oi: OiHourBar[] }) {
  const hour = (ms: number) => new Date(ms).toLocaleTimeString("de-CH", { hour: "2-digit", timeZone: "Europe/Zurich" });
  const note = oiNote(oi);
  return (
    <span className="mt-1.5 block" aria-label="Spot-Druck und Open Interest je Stunde, letzte 12 Stunden">
      <HourBarRow
        items={bars.map((b) => ({ startMs: b.startMs, value: b.netPct, complete: b.complete }))}
        label="Spot"
        floor={10}
        posClass="bg-up"
        negClass="bg-down"
        unit="%"
        digits={0}
      />
      {oi.some((b) => b.changePct !== null) && (
        <HourBarRow
          items={oi.map((b) => ({ startMs: b.startMs, value: b.changePct, complete: b.complete }))}
          label="OI"
          floor={0.5}
          posClass="bg-blue-500"
          negClass="bg-text-faint"
          unit="%"
          digits={2}
        />
      )}
      <span className="flex justify-between pl-9 text-[10px] text-text-faint">
        <span>{bars[0] ? hour(bars[0].startMs) : ""}</span>
        {note ? (
          <span className={note.tone === "out" ? "text-text-muted" : "text-blue-400"}>{note.text}</span>
        ) : (
          <span>je Stunde</span>
        )}
        <span>jetzt</span>
      </span>
    </span>
  );
}

function Question({ row, children, extra }: { row: LageRow; children?: ReactNode; extra?: ReactNode }) {
  return (
    <details
      className="group border-b border-border/50 py-2.5 last:border-b-0"
      onToggle={(e) => e.currentTarget.open && logUsage(`step:lage-${row.id}`)}
    >
      <summary className="flex cursor-pointer select-none list-none items-start gap-3 [&::-webkit-details-marker]:hidden">
        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${LIGHT_DOT[row.light]}`} aria-hidden />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex items-baseline justify-between gap-2">
            <span className="text-[11px] uppercase tracking-[0.12em] text-text-faint">{row.title}</span>
            <span className={`shrink-0 text-xs font-medium ${LIGHT_TEXT[row.light]}`}>{row.chip}</span>
          </span>
          <span className="block text-sm text-text tabular">{row.line}</span>
          {extra}
        </span>
        <span aria-hidden className="pt-1 text-xs text-text-faint transition-transform group-open:rotate-180">
          ▾
        </span>
      </summary>
      {children && <div className="mt-3 space-y-3">{children}</div>}
    </details>
  );
}

export default function LageCard({
  timeframe,
  marketState,
  etfFlows,
  events,
  liquidationZones,
  details,
}: {
  timeframe: TimeframeId;
  marketState: MarketState | null;
  etfFlows: EtfFlowDay[];
  events: EconomicCalendarEvent[];
  liquidationZones: { side: "long" | "short"; priceLow: number; priceHigh: number; massUsd: number }[];
  /** Bisherige Kacheln als Details unter der jeweiligen Frage. */
  details: Partial<Record<LageRow["id"], ReactNode>>;
}) {
  const { latest } = useLivePriceData();
  const { bundle, fetchedSinceIso, fetchedAtMs } = useDashboardPoll();
  const [premium, setPremium] = useState<PremiumSummary | null>(null);
  const [lastResult, setLastResult] = useState<EconomicEventResult | null>(null);
  const [lastFomc, setLastFomc] = useState<EconomicEventResult | null>(null);
  const [rateChanges, setRateChanges] = useState<FedRateChange[]>([]);
  const [twoYear, setTwoYear] = useState<number | null>(null);
  const [usdtDom, setUsdtDom] = useState<{ nowPct: number | null; change24hPp: number | null }>({ nowPct: null, change24hPp: null });
  const [spotPoints, setSpotPoints] = useState<SpotPressurePoint[]>([]);
  const [oiRows, setOiRows] = useState<OiHourRow[]>([]);

  // Spot-Druck der letzten 12 Stunden fuer die Stundenbalken (alle 5 Min,
  // nur solange die Seite sichtbar ist).
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const since = new Date(Date.now() - SPOT_HOURS * 3_600_000).toISOString();
      const [spotRes, oiRes] = await Promise.all([
        supabase.rpc("get_spot_pressure_series", { p_since: since, p_max_points: 300 }),
        supabase.rpc("get_oi_hourly", { p_hours: SPOT_HOURS + 1 }),
      ]);
      if (cancelled) return;
      if (spotRes.data) setSpotPoints(spotRes.data as SpotPressurePoint[]);
      if (oiRes.data) setOiRows(oiRes.data as OiHourRow[]);
    };
    load();
    const stop = setVisibleInterval(load, SPOT_REFRESH_MS);
    return () => {
      cancelled = true;
      stop();
    };
  }, []);
  const [nowMs, setNowMs] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/coinbase-premium");
        const json = await res.json();
        if (!cancelled && json?.success) setPremium(json.summary as PremiumSummary);
      } catch {
        // Ohne Praemie zaehlt nur der ETF-Fluss.
      }
    };
    load();
    const stop = setVisibleInterval(load, PREMIUM_REFRESH_MS);
    return () => {
      cancelled = true;
      stop();
    };
  }, []);

  useEffect(() => {
    supabase
      .from("economic_event_results")
      .select("event_key, event_date, bias, summary, created_at")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data }) => setLastResult((data as EconomicEventResult | null) ?? null));
    supabase
      .from("economic_event_results")
      .select("event_key, event_date, bias, summary, created_at")
      .eq("event_key", "fomc")
      .order("event_date", { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data }) => setLastFomc((data as EconomicEventResult | null) ?? null));
    // Zinskurs: Fed-Zielband (fed_rate_changes) und 2J-Rendite (macro_snapshots).
    supabase
      .from("fed_rate_changes")
      .select("effective_date, lower_pct, upper_pct")
      .order("effective_date", { ascending: false })
      .limit(12)
      .then(({ data }) =>
        setRateChanges(
          ((data ?? []) as { effective_date: string; lower_pct: number | string; upper_pct: number | string }[]).map((r) => ({
            effective_date: r.effective_date,
            lower_pct: Number(r.lower_pct),
            upper_pct: Number(r.upper_pct),
          }))
        )
      );
    supabase
      .from("macro_snapshots")
      .select("last_price")
      .eq("symbol", "DGS2")
      .eq("status", "ok")
      .order("timestamp_utc", { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data }) => setTwoYear(data?.last_price == null ? null : Number(data.last_price)));

    // USDT-Dominanz (collect-macro, Symbol USDT.D): letzter Wert und Aenderung
    // gegen den Wert von vor ~24 h (aelteste Zeile im 30-h-Fenster, die >= 22 h alt ist).
    supabase
      .from("macro_snapshots")
      .select("last_price, timestamp_utc")
      .eq("symbol", "USDT.D")
      .eq("status", "ok")
      .gte("timestamp_utc", new Date(Date.now() - 30 * 3_600_000).toISOString())
      .order("timestamp_utc", { ascending: false })
      .limit(80)
      .then(({ data }) => {
        const rows = (data ?? []) as { last_price: number | string | null; timestamp_utc: string }[];
        if (rows.length === 0 || rows[0].last_price == null) return;
        const now = Number(rows[0].last_price);
        const cutoff = Date.parse(rows[0].timestamp_utc) - 22 * 3_600_000;
        const ref = rows.find((r) => Date.parse(r.timestamp_utc) <= cutoff && r.last_price != null);
        setUsdtDom({ nowPct: now, change24hPp: ref ? now - Number(ref.last_price) : null });
      });
  }, []);

  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    tick();
    const id = setInterval(tick, CLOCK_MS);
    return () => clearInterval(id);
  }, []);

  const context = deriveMarketContext(bundle, timeframe, fetchedSinceIso, fetchedAtMs);
  const spotSummary = bundle.spot_summary;
  const spotPerp = useSpotPerpSummary({
    sinceIso: fetchedSinceIso,
    windowMinutes: getTimeframe(timeframe).minutes,
    spotBuy: spotSummary?.sum_taker_buy_vol ?? null,
    spotSell: spotSummary?.sum_taker_sell_vol ?? null,
  });
  const positioning = summarizePositioning(
    [bundle.positioning_binance, bundle.positioning_bybit, bundle.positioning_okx, bundle.positioning_bitget],
    bundle.positioning_binance
  );
  const liq = nearestLiquidationTargets(liquidationZones, latest?.last_price ?? null);

  const etfDays = etfFlows.slice(0, ETF_DAYS);
  const etfSum = etfDays.length > 0 ? etfDays.reduce((s, f) => s + (f.total_flow_usd_m ?? 0), 0) : null;
  const sentiment = marketState?.factors?.sentiment?.basis as { value?: number; classification?: string } | undefined;
  const macroBasis = marketState?.factors?.macro?.basis as { regime?: string } | undefined;

  const upcomingEvents =
    nowMs === null
      ? []
      : events
          .filter((e) => MACRO_KEYS.includes(e.event_key))
          .map((e) => ({ e, ms: economicEventMarkMs(e.event_key, e.event_date) }))
          .filter((x): x is { e: EconomicCalendarEvent; ms: number } => x.ms !== null && x.ms > nowMs)
          .sort((a, b) => a.ms - b.ms);
  const nextEvent = upcomingEvents[0] ?? null;
  const rate = nowMs === null ? null : rateCourse(rateChanges, twoYear, nowMs);
  const spotBars = nowMs === null ? [] : hourlySpotNet(spotPoints, nowMs);
  const oiBars = nowMs === null ? [] : alignOiBars(oiRows, spotBars.map((b) => b.startMs), nowMs);
  const turn = nowMs === null ? null : spotTurn(spotBars, spotPerp.result.spotDirection, nowMs);
  const labelFor = (key: string) => events.find((e) => e.event_key === key)?.label ?? key.toUpperCase();

  const rows: LageRow[] = [
    driverRow({
      spot: spotPerp.result.spotDirection,
      perp: spotPerp.result.perpDirection,
      verdictLabel: spotPerp.result.verdict?.label ?? null,
      oiChangePct: context.oiChangePct,
      scenarioLabel: context.result.label,
      turn,
    }),
    leverageRow({
      fundingPct: latest?.funding_rate == null ? null : fundingPctPer8h(latest.funding_rate),
      crowdLongPct: positioning?.crowdLongPct ?? null,
      liqAbove: liq.above?.low ?? null,
      liqBelow: liq.below?.high ?? null,
    }),
    usInvestorsRow({
      etfLastUsdM: etfDays[0]?.total_flow_usd_m ?? null,
      etfSumUsdM: etfSum,
      etfDays: etfDays.length,
      etfDateText: etfDays[0] ? etfDateText(etfDays[0].flow_date) : null,
      usClosed: nowMs !== null && isUsWeekend(nowMs),
      premiumPct: premium?.currentPct ?? null,
      premiumLabel: premium?.label ?? null,
      fearGreed: typeof sentiment?.value === "number" ? sentiment.value : null,
      fearGreedLabel: sentiment?.classification ?? null,
    }),
    macroRow({
      next:
        nextEvent && nowMs !== null
          ? {
              label: nextEvent.e.label,
              whenText: `${dateCh(nextEvent.ms)} ${timeCh(nextEvent.ms)}`,
              hoursAway: (nextEvent.ms - nowMs) / 3_600_000,
            }
          : null,
      lastResult: lastResult
        ? { label: labelFor(lastResult.event_key), bias: lastResult.bias, dateText: dateCh(Date.parse(lastResult.event_date)) }
        : null,
      regime: macroBasis?.regime ?? null,
      rate: rate ? { short: rate.short, light: rate.light } : null,
    }),
    usdtRow(usdtDom),
  ];
  const overall = overallSentence(rows);

  return (
    <section className="rounded-lg border border-border bg-surface p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5">
          <h2 className="text-[11px] uppercase tracking-[0.14em] text-text-faint">Marktlage</h2>
          <PanelInfo title="Marktlage" content={lageInfo} />
        </span>
        <span className="text-[11px] text-text-faint">Zeitraum {getTimeframe(timeframe).label}</span>
      </div>
      <p className={`text-base font-medium leading-snug ${LIGHT_TEXT[overall.light]}`}>{overall.text}</p>
      <div>
        {rows.map((r) => (
          <Question
            key={r.id}
            row={r}
            extra={r.id === "driver" && spotBars.some((b) => b.netPct !== null) ? <SpotHourBars bars={spotBars} oi={oiBars} /> : undefined}
          >
            {r.id === "macro" && (
              <MacroDetail
                upcoming={upcomingEvents.map(({ e, ms }) => ({ label: e.label, key: e.event_key, ms }))}
                lastResult={lastResult}
                lastLabel={lastResult ? MACRO_EVENT_GUIDE[lastResult.event_key]?.short ?? labelFor(lastResult.event_key) : null}
                lastFomc={lastFomc}
                rate={rate}
                nowMs={nowMs}
              />
            )}
            {details[r.id]}
          </Question>
        ))}
      </div>
    </section>
  );
}
