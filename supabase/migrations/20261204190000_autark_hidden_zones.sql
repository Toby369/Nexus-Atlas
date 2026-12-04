-- Ausgeblendete Zonen aus AutarkTrade (Toby 04.12.2026: "wenn ich alte
-- Zeichnungen ausblende, will ich gewarnt werden, wenn der Kurs dorthin
-- zurueckkommt"). Der Sync schickte bisher nur sichtbare Zeichnungen. Neu
-- schickt autark_sync.py die VERSTECKTEN Rechtecke/Horizontalen/Strahlen im
-- selben 5-Min-Request als "hidden_zones" mit; sie landen hier, NICHT in
-- own_zones (dort rechnen Regelcheck, Plan und Stops nur mit sichtbaren Zonen).
--
-- Kein zusaetzlicher Request und keine zusaetzliche RPC: replace_own_zones_from_autark
-- bekommt einen dritten, optionalen Parameter p_hidden (null = unveraendert
-- lassen, aeltere Skriptversion). Speicher: hoechstens ~100 Zeilen, ersetzt
-- statt angehaengt, waechst nicht.

create table if not exists public.autark_hidden_zones (
  autark_id integer primary key,
  price_low numeric not null,
  price_high numeric not null,
  label text,
  synced_at timestamptz not null default now(),
  constraint autark_hidden_zones_range check (price_low > 0 and price_high >= price_low)
);

alter table public.autark_hidden_zones enable row level security;
create policy "Public read access" on public.autark_hidden_zones for select using (true);
revoke all on public.autark_hidden_zones from anon, authenticated;
grant select on public.autark_hidden_zones to anon, authenticated;
grant select, insert, update, delete on public.autark_hidden_zones to service_role;

alter table public.autark_sync_status
  add column if not exists hidden_zone_count integer;

-- Signatur aendert sich: die alte Zwei-Parameter-Version entfernen, sonst ist
-- der Aufruf mit (p_zones, p_allow_empty) mehrdeutig.
drop function if exists public.replace_own_zones_from_autark(jsonb, boolean);

create or replace function public.replace_own_zones_from_autark(
  p_zones jsonb,
  p_allow_empty boolean,
  p_hidden jsonb default null
)
returns integer
language plpgsql
set search_path to 'public'
as $$
declare
  n integer;
  changed boolean;
  hidden_changed boolean;
  n_hidden integer;
begin
  if jsonb_typeof(p_zones) <> 'array' then
    raise exception 'p_zones muss eine Liste sein';
  end if;
  if jsonb_array_length(p_zones) = 0 and not p_allow_empty then
    raise exception 'Leere Zonenliste abgelehnt (ohne p_allow_empty)';
  end if;

  with neu as (
    select (z->>'lo')::numeric as price_low,
           (z->>'hi')::numeric as price_high,
           nullif(left(coalesce(z->>'label', ''), 120), '') as label,
           nullif(z->>'id', '')::integer as autark_id
    from jsonb_array_elements(p_zones) as z
    where (z->>'lo')::numeric > 0 and (z->>'hi')::numeric >= (z->>'lo')::numeric
  )
  select (select count(*) from neu),
         exists (
           (select price_low, price_high, label, autark_id from neu
            except
            select price_low, price_high, label, autark_id from public.own_zones where source = 'autark')
           union all
           (select price_low, price_high, label, autark_id from public.own_zones
            except
            select price_low, price_high, label, autark_id from neu)
         )
    into n, changed;

  if changed then
    delete from public.own_zones where true;
    insert into public.own_zones (price, price_low, price_high, label, source, autark_id)
    select (lo + hi) / 2, lo, hi, nullif(left(coalesce(z->>'label', ''), 120), ''), 'autark', nullif(z->>'id', '')::integer
    from jsonb_array_elements(p_zones) as z,
         lateral (select (z->>'lo')::numeric as lo, (z->>'hi')::numeric as hi) as v
    where lo > 0 and hi >= lo;
  end if;

  -- Ausgeblendete Zonen: eine leere Liste ist gueltig (alles wieder eingeblendet).
  if p_hidden is not null then
    if jsonb_typeof(p_hidden) <> 'array' then
      raise exception 'p_hidden muss eine Liste sein';
    end if;
    with neu as (
      select distinct on (autark_id) autark_id, price_low, price_high, label
      from (
        select nullif(z->>'id', '')::integer as autark_id,
               (z->>'lo')::numeric as price_low,
               (z->>'hi')::numeric as price_high,
               nullif(left(coalesce(z->>'label', ''), 120), '') as label
        from jsonb_array_elements(p_hidden) as z
      ) s
      where autark_id is not null and price_low > 0 and price_high >= price_low
    )
    select (select count(*) from neu),
           exists (
             (select autark_id, price_low, price_high, label from neu
              except
              select autark_id, price_low, price_high, label from public.autark_hidden_zones)
             union all
             (select autark_id, price_low, price_high, label from public.autark_hidden_zones
              except
              select autark_id, price_low, price_high, label from neu)
           )
      into n_hidden, hidden_changed;

    if hidden_changed then
      delete from public.autark_hidden_zones where true;
      insert into public.autark_hidden_zones (autark_id, price_low, price_high, label)
      select distinct on (autark_id) autark_id, price_low, price_high, label
      from (
        select nullif(z->>'id', '')::integer as autark_id,
               (z->>'lo')::numeric as price_low,
               (z->>'hi')::numeric as price_high,
               nullif(left(coalesce(z->>'label', ''), 120), '') as label
        from jsonb_array_elements(p_hidden) as z
      ) s
      where autark_id is not null and price_low > 0 and price_high >= price_low;
    end if;
  end if;

  update public.autark_sync_status
     set last_sync_at = now(),
         last_change_at = case when changed then now() else last_change_at end,
         zone_count = n,
         hidden_zone_count = case when p_hidden is not null then n_hidden else hidden_zone_count end
   where id = 1;
  return n;
end;
$$;

revoke all on function public.replace_own_zones_from_autark(jsonb, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.replace_own_zones_from_autark(jsonb, boolean, jsonb) to service_role;
