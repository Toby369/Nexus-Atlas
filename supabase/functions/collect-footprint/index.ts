import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { lastClosedQuarters, summarizeFootprint, type Trade } from "../_shared/footprintCore.ts";

// NEXUS Footprint-Sammler (15m, Binance Perp BTCUSDT).
//
// Holt die Einzeltrades (aggTrades) der zuletzt abgeschlossenen 15m-Fenster und
// legt je Fenster EINE kleine Zusammenfassung ab (POC, Delta, gestapelte
// Imbalances, Zeilenleiter als kompaktes JSON). Rohtrades werden nie
// gespeichert. Rechenregeln: supabase/functions/_shared/footprintCore.ts.
//
// Last und Grenzen (bewusst klein gehalten, siehe CLAUDE.md: DB < 500 MB,
// Log-Kontingent):
//  - Laeuft alle 15 Min, holt nur Fenster, die noch fehlen (Aufholen bis 2 h).
//  - Ein typisches Fenster hat 10'000-30'000 Trades = 10-30 Abfragen an Binance
//    (aggTrades, Gewicht 20, Limit der IP 2400/Min). Hoechstens MAX_REQUESTS_PER_WINDOW
//    je Fenster und MAX_WINDOWS_PER_RUN je Lauf; Nachrichtenspitzen mit >100k Trades
//    werden NICHT verarbeitet, sondern als truncated=true markiert (keine halben
//    Footprints).
//  - Bei HTTP 429/418 bricht der Lauf ab und versucht es beim naechsten Mal.
const SYMBOL = "BTCUSDT";
const API = "https://fapi.binance.com/fapi/v1/aggTrades";
const PAGE_LIMIT = 1000;
const LOOKBACK_WINDOWS = 8;
const MAX_WINDOWS_PER_RUN = 3;
const MAX_REQUESTS_PER_WINDOW = 110;
const RUN_TIME_BUDGET_MS = 100_000;
const QUARTER_MS = 900_000;

class RateLimited extends Error {}

// deno-lint-ignore no-explicit-any
type Json = Record<string, any>;

async function getJson(url: string, attempt = 0): Promise<Json[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (res.status === 429 || res.status === 418) throw new RateLimited(`Binance ${res.status}`);
    if (res.status >= 500 && attempt < 1) {
      await new Promise((r) => setTimeout(r, 500));
      return getJson(url, attempt + 1);
    }
    if (!res.ok) throw new Error(`Binance ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWindowTrades(start: number): Promise<{ trades: Trade[]; truncated: boolean; requests: number }> {
  const end = start + QUARTER_MS;
  const trades: Trade[] = [];
  let requests = 0;
  let fromId: number | null = null;
  while (true) {
    if (requests >= MAX_REQUESTS_PER_WINDOW) return { trades, truncated: true, requests };
    const url = fromId === null
      ? `${API}?symbol=${SYMBOL}&startTime=${start}&endTime=${end - 1}&limit=${PAGE_LIMIT}`
      : `${API}?symbol=${SYMBOL}&fromId=${fromId}&limit=${PAGE_LIMIT}`;
    const page = await getJson(url);
    requests++;
    let reachedEnd = false;
    for (const a of page) {
      const t = Number(a.T);
      if (t >= end) {
        reachedEnd = true;
        break;
      }
      trades.push({ t, price: Number(a.p), qty: Number(a.q), buyerMaker: a.m === true });
    }
    if (reachedEnd || page.length < PAGE_LIMIT) return { trades, truncated: false, requests };
    fromId = Number(page[page.length - 1].a) + 1;
  }
}

Deno.serve(async (_req: Request) => {
  const started = Date.now();
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  const wanted = lastClosedQuarters(started, LOOKBACK_WINDOWS); // juengstes zuerst
  const { data: existing, error: readErr } = await supabase
    .from("footprint_15m")
    .select("open_time")
    .eq("symbol", SYMBOL)
    .in("open_time", wanted.map((t) => new Date(t).toISOString()));
  if (readErr) {
    return new Response(JSON.stringify({ success: false, error: readErr.message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
  const have = new Set((existing ?? []).map((r: Json) => Date.parse(r.open_time)));
  const missing = wanted.filter((t) => !have.has(t)).reverse().slice(0, MAX_WINDOWS_PER_RUN); // aelteste zuerst

  const results: Json[] = [];
  for (const start of missing) {
    if (Date.now() - started > RUN_TIME_BUDGET_MS) {
      results.push({ window: new Date(start).toISOString(), skipped: "Zeitbudget" });
      continue;
    }
    try {
      const { trades, truncated, requests } = await fetchWindowTrades(start);
      const openIso = new Date(start).toISOString();
      let row: Json;
      if (truncated) {
        row = { symbol: SYMBOL, open_time: openIso, truncated: true, trades: trades.length };
      } else {
        const s = summarizeFootprint(start, trades);
        if (!s) {
          results.push({ window: openIso, skipped: "keine Trades" });
          continue;
        }
        row = {
          symbol: SYMBOL,
          open_time: openIso,
          row_size: s.rowSize,
          trades: s.trades,
          volume: s.volume,
          delta: s.delta,
          delta_pct: s.deltaPct,
          open_price: s.open,
          high_price: s.high,
          low_price: s.low,
          close_price: s.close,
          poc_price: s.pocPrice,
          poc_bid: s.pocBid,
          poc_ask: s.pocAsk,
          poc_zone: s.pocZone,
          buy_imbalances: s.buyImbalances,
          sell_imbalances: s.sellImbalances,
          buy_stack_rows: s.buyStack?.rows ?? null,
          buy_stack_low: s.buyStack?.low ?? null,
          buy_stack_high: s.buyStack?.high ?? null,
          sell_stack_rows: s.sellStack?.rows ?? null,
          sell_stack_low: s.sellStack?.low ?? null,
          sell_stack_high: s.sellStack?.high ?? null,
          divergence: s.divergence,
          rows: s.rows.map((r) => [r.price, r.bid, r.ask]),
          truncated: false,
        };
      }
      const { error } = await supabase.from("footprint_15m").upsert(row, { onConflict: "symbol,open_time" });
      if (error) throw new Error(error.message);
      results.push({ window: openIso, trades: trades.length, requests, truncated });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      results.push({ window: new Date(start).toISOString(), error: message });
      if (err instanceof RateLimited) break; // naechster Lauf macht weiter
    }
  }

  const failed = results.filter((r) => r.error).length;
  return new Response(JSON.stringify({ success: failed === 0, missing: missing.length, results, ms: Date.now() - started }), {
    status: failed === 0 ? 200 : 500,
    headers: { "Content-Type": "application/json" },
  });
});
