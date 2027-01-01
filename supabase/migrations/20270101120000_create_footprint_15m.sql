-- Footprint-Zusammenfassung je 15m-Kerze (Binance Perp BTCUSDT), Toby 01.01.2027.
-- Befuellt von der Edge Function collect-footprint aus Einzeltrades (aggTrades);
-- Rohtrades werden nicht gespeichert. Rechenregeln: supabase/functions/_shared/footprintCore.ts.
-- Wachstum: 96 Zeilen pro Tag, je ca. 0.7-1.5 KB (Zeilenleiter als kompaktes JSON)
-- = rund 100 KB pro Tag, bei 35 Tagen Aufbewahrung ca. 3-4 MB (DB-Stand 289 MB, Grenze 500 MB).
-- Aufbewahrung 35 Tage (pg_cron, taeglich, direkt in SQL).
create table public.footprint_15m (
  symbol text not null,
  open_time timestamptz not null,
  row_size numeric,
  trades integer,
  volume numeric,
  delta numeric,
  delta_pct numeric,
  open_price numeric,
  high_price numeric,
  low_price numeric,
  close_price numeric,
  poc_price numeric,
  poc_bid numeric,
  poc_ask numeric,
  poc_zone text check (poc_zone in ('upper_wick', 'lower_wick', 'body')),
  buy_imbalances integer,
  sell_imbalances integer,
  buy_stack_rows integer,
  buy_stack_low numeric,
  buy_stack_high numeric,
  sell_stack_rows integer,
  sell_stack_low numeric,
  sell_stack_high numeric,
  divergence text check (divergence in ('bullish', 'bearish')),
  -- [[Zeilenuntergrenze, Bid, Ask], ...] aufsteigend nach Preis
  rows jsonb,
  -- true: Fenster mit zu vielen Trades (Nachrichtenspitze), nicht ausgewertet
  truncated boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (symbol, open_time)
);
comment on table public.footprint_15m is 'Footprint je 15m-Kerze (Binance Perp): POC, Delta, gestapelte Imbalances, Zeilenleiter. Bid = aggressive Verkaeufer, Ask = aggressive Kaeufer. truncated = Nachrichtenspitze, nicht ausgewertet.';
create index footprint_15m_open_time_idx on public.footprint_15m (open_time desc);

-- Muster in Nexus: RLS an, oeffentlich lesbar, Schreiben nur serverseitig (Service-Role).
alter table public.footprint_15m enable row level security;
create policy "Public read access" on public.footprint_15m for select using (true);
grant select on public.footprint_15m to anon, authenticated;
grant select, insert, update, delete on public.footprint_15m to service_role;
revoke insert, update, delete, truncate, references, trigger on public.footprint_15m from anon, authenticated;

select cron.schedule(
  'purge-footprint-15m-daily',
  '41 3 * * *',
  $$ delete from public.footprint_15m where open_time < now() - interval '35 days'; $$
);
