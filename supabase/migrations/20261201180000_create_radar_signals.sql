-- Momentum-Radar-Signale aus AutarkTrade (Toby 01.12.2026,
-- docs/research/RADAR-NEXUS-PLAN_2026-12-01.md, Phase 1).
-- AutarkTrade-Alarme der Art "momentum" kommen ueber webhook-autark; die
-- Edge Function legt je Treffer (daten.treffer) eine Zeile hier ab.
-- Wachstum: wenige Dutzend Zeilen pro Tag, unter 1 MB pro Monat.
-- Aufbewahrung 30 Tage (pg_cron, taeglich, direkt in SQL ohne Edge-Function-Umweg).
create table public.radar_signals (
  id bigint generated always as identity primary key,
  received_at timestamptz not null default now(),
  sent_at timestamptz,
  alarm_id bigint,
  symbol text not null,
  markt text not null check (markt in ('futures', 'spot')),
  tf text not null,
  seite text not null check (seite in ('long', 'short')),
  stark boolean not null,
  divergenz boolean not null default false,
  w numeric,
  preis numeric
);
create index radar_signals_received_at_idx on public.radar_signals (received_at desc);
-- Eine Zustellung (alarm_id + sent_at) schreibt jeden Treffer nur einmal.
create unique index radar_signals_delivery_uq on public.radar_signals (alarm_id, symbol, markt, tf, sent_at);

-- Muster in Nexus: RLS an, oeffentlich lesbar, Schreiben nur serverseitig (Service-Role).
alter table public.radar_signals enable row level security;
create policy "Public read access" on public.radar_signals for select using (true);
grant select on public.radar_signals to anon, authenticated;
grant select, insert, update, delete on public.radar_signals to service_role;
grant usage on sequence public.radar_signals_id_seq to service_role;
revoke insert, update, delete, truncate, references, trigger on public.radar_signals from anon, authenticated;
revoke usage on sequence public.radar_signals_id_seq from anon, authenticated;

select cron.schedule(
  'purge-radar-signals-daily',
  '23 3 * * *',
  $$ delete from public.radar_signals where received_at < now() - interval '30 days'; $$
);
