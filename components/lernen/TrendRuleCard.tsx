"use client";

import { useEffect, useState } from "react";
import {
  TREND_RULE_CHECKLIST,
  TREND_RULE_TARGET,
  type RuleSummary,
  type RuleTrade,
  type Side,
  type Trend,
} from "@/lib/trendRule";

// Trend-Regel (Toby 06.12.2026): Checkliste vor dem Einstieg und Test-Zaehler
// fuer die naechsten 30-50 BTC-Trades. Daten aus /api/trend-rule (privat).

interface ApiData {
  start: string;
  now: { trend1h: Trend; trend4h: Trend; allowed: Side | null };
  summary: RuleSummary;
  trades: RuleTrade[];
}

const TREND_STYLE: Record<Trend, string> = {
  steigend: "text-up",
  fallend: "text-down",
  unklar: "text-text-faint",
};

const usd = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toLocaleString("de-CH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;

function dateCh(iso: string): string {
  return new Date(iso).toLocaleString("de-CH", {
    timeZone: "Europe/Zurich",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function TrendRuleCard() {
  const [data, setData] = useState<ApiData | null>(null);
  const [error, setError] = useState("");
  const [checked, setChecked] = useState<boolean[]>(TREND_RULE_CHECKLIST.map(() => false));

  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const res = await fetch("/api/trend-rule", { cache: "no-store" });
        const json = await res.json();
        if (!alive) return;
        if (!json.success) throw new Error(json.error ?? "Fehler");
        setData(json);
        setError("");
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      }
    }
    load();
    const id = setInterval(load, 5 * 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const allDone = checked.every(Boolean);
  const s = data?.summary;
  const startCh = data ? data.start.split("-").reverse().join(".") : "";

  return (
    <div className="rounded-lg border border-border bg-surface p-3 space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-text">Trend-Regel</h3>
        <p className="text-xs text-text-muted mt-0.5">
          Aus deinem Journal (28.11.): Gegen den Trend hast du pro Trade doppelt so viel verloren. Jetzt der echte Test mit
          den nächsten {TREND_RULE_TARGET.min}–{TREND_RULE_TARGET.max} Trades.
        </p>
      </div>

      {data && (
        <div className="rounded-md border border-border bg-surface-raised p-2.5 text-xs space-y-1">
          <div className="flex flex-wrap gap-x-3 gap-y-0.5">
            <span>
              1h-Trend: <span className={TREND_STYLE[data.now.trend1h]}>{data.now.trend1h}</span>
            </span>
            <span>
              4h-Trend: <span className={TREND_STYLE[data.now.trend4h]}>{data.now.trend4h}</span>
            </span>
          </div>
          <div className="font-medium">
            {data.now.allowed === "long" ? (
              <span className="text-up">Jetzt erlaubt: nur Long</span>
            ) : data.now.allowed === "short" ? (
              <span className="text-down">Jetzt erlaubt: nur Short</span>
            ) : (
              <span className="text-accent">Jetzt kein Trade: 1h und 4h zeigen nicht in dieselbe Richtung</span>
            )}
          </div>
          <div className="text-[11px] text-text-faint">Trend: Schluss über EMA50 über EMA200 (steigend) oder umgekehrt, letzte abgeschlossene Kerze.</div>
        </div>
      )}

      <div className="space-y-1.5">
        <div className="text-xs font-medium text-text">Vor dem Einstieg</div>
        {TREND_RULE_CHECKLIST.map((item, i) => (
          <label key={item} className="flex items-start gap-2 text-xs text-text-muted cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5 accent-[var(--accent)]"
              checked={checked[i]}
              onChange={(e) => setChecked((c) => c.map((v, j) => (j === i ? e.target.checked : v)))}
            />
            <span>{item}</span>
          </label>
        ))}
        <div className="flex items-center gap-2 text-xs">
          <span className={allDone ? "text-up" : "text-text-faint"}>
            {allDone ? "Alle drei erfüllt: Der Trade passt zur Regel." : "Fehlt ein Punkt: kein Trade."}
          </span>
          {checked.some(Boolean) && (
            <button
              type="button"
              onClick={() => setChecked(TREND_RULE_CHECKLIST.map(() => false))}
              className="ml-auto text-text-faint hover:text-text-muted underline"
            >
              zurücksetzen
            </button>
          )}
        </div>
      </div>

      {error && <div className="text-xs text-down">Test-Daten nicht geladen: {error}</div>}

      {s && (
        <div className="space-y-2">
          <div className="text-xs font-medium text-text">
            Test seit {startCh}: {s.total} von {TREND_RULE_TARGET.min} Trades
          </div>
          <div className="h-1.5 rounded-full bg-surface-raised overflow-hidden">
            <div className="h-full bg-accent" style={{ width: `${Math.min(100, (s.total / TREND_RULE_TARGET.min) * 100)}%` }} />
          </div>
          {s.total === 0 ? (
            <p className="text-xs text-text-faint">
              Noch keine BTC-Trades seit Teststart. Nexus prüft jeden Trade aus AutarkTrade selbst: Trend beim Einstieg und ob
              ein Stop eingetragen war.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-md border border-up/30 p-2">
                  <div className="text-text-faint">Nach Regel</div>
                  <div className="text-text">
                    {s.ruleOk.count} {s.ruleOk.count === 1 ? "Trade" : "Trades"} · {s.ruleOk.wins} Gewinner
                  </div>
                  <div className={s.ruleOk.pnl >= 0 ? "text-up" : "text-down"}>{usd(s.ruleOk.pnl)}</div>
                </div>
                <div className="rounded-md border border-border p-2">
                  <div className="text-text-faint">Gegen die Regel</div>
                  <div className="text-text">
                    {s.other.count} {s.other.count === 1 ? "Trade" : "Trades"} · {s.other.wins} Gewinner
                  </div>
                  <div className={s.other.pnl >= 0 ? "text-up" : "text-down"}>{usd(s.other.pnl)}</div>
                </div>
              </div>
              <ul className="space-y-1">
                {data!.trades.slice(0, 10).map((t) => (
                  <li key={t.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-text-muted">
                    <span className="text-text-faint">{dateCh(t.entryTime)}</span>
                    <span className={t.side === "long" ? "text-up" : "text-down"}>{t.side === "long" ? "Long" : "Short"}</span>
                    <span className={t.withTrend ? "text-up" : "text-accent"}>{t.withTrend ? "mit Trend" : "gegen/ohne Trend"}</span>
                    <span className={t.hasStop ? "text-up" : "text-accent"}>{t.hasStop ? "Stop" : "kein Stop"}</span>
                    {t.netPnl !== null && <span className={`ml-auto ${t.netPnl >= 0 ? "text-up" : "text-down"}`}>{usd(t.netPnl)}</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="text-[11px] text-text-faint">
            Punkt 3 (nur Stop oder Ziel) kann Nexus nicht prüfen, das Ziel steht nicht im Journal. Den Stop sieht Nexus nur,
            wenn er in AutarkTrade eingetragen ist.
          </p>
        </div>
      )}
    </div>
  );
}
