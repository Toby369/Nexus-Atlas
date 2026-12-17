-- Ideen ohne Zeitverfall (Toby 13.12.2026): Eine Idee aus dem Tagesplan lebt
-- ueber den Tag hinaus, bis sie verpasst, ungueltig, gestrichen oder nach dem
-- Einstieg durch Ziel/Stop entschieden ist. Eine Zeile pro Idee (id = id des
-- Szenarios im Plan-JSON). Schreiben nur serverseitig: /api/daily-plan
-- (Anlegen/Aendern/Streichen) und send-state-change-push (Auswertung an den
-- 15m-Kerzen, alle 15 Min).
--
-- Groesse: wenige Ideen pro Tag, je < 1 KB -> deutlich unter 1 MB pro Jahr,
-- keine Aufbewahrungsfrist noetig (Auswertung braucht die ganze Historie).

create table public.plan_ideas (
  id uuid primary key,
  plan_date date not null,
  letter text not null,
  dir text not null check (dir in ('long', 'short')),
  idea text not null default '',
  zone_lo numeric,
  zone_hi numeric,
  entry numeric not null,
  stop numeric not null,
  target numeric not null,
  invalid_at numeric,
  invalid_tf text not null default '4h' check (invalid_tf in ('1h', '4h', '1d')),
  set_at timestamptz not null,
  state text not null default 'waiting'
    check (state in ('waiting', 'open', 'target', 'stop', 'missed', 'invalid', 'ambiguous', 'cancelled')),
  evaluated_until timestamptz not null,
  last_close numeric,
  triggered_at timestamptz,
  resolved_at timestamptz,
  r numeric,
  mfe_r numeric,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index plan_ideas_active_idx on public.plan_ideas (evaluated_until) where state in ('waiting', 'open');
create index plan_ideas_plan_date_idx on public.plan_ideas (plan_date);

-- Muster in Nexus: RLS an, oeffentlich lesbar (wie daily_plans), Schreiben nur Service-Role.
alter table public.plan_ideas enable row level security;
create policy "Public read access" on public.plan_ideas for select using (true);
revoke all on public.plan_ideas from anon, authenticated;
grant select on public.plan_ideas to anon, authenticated;
grant select, insert, update, delete on public.plan_ideas to service_role;
