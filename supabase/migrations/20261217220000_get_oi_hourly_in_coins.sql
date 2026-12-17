-- OI je Stunde in COINS statt USD (Toby 17.12.2026, Stufe 1 aus dem Entwurf
-- "Stunden-OI in Coins").
--
-- Problem: get_oi_hourly (20261126190000) rechnete mit open_interest_usd. Der
-- Dollarwert steigt mit dem Preis, ohne dass eine Position dazukommt, und
-- verfaelscht die Stunden-Balken in "Wer treibt?". Die OI-Karte und der
-- Marktkontext rechnen dagegen mit open_interest (Coins).
-- Beispiel 15.12.2026 (7 Boersen, Aenderung zur Vorstunde, USD -> Coins):
--   06 Uhr (Preis -1,75 %): -0,18 % -> +1,59 %  (neue Shorts, nicht "Hebel raus")
--   07 Uhr (Preis +1,19 %): +1,39 % -> +0,22 %  (kaum neue Positionen)
--   08 Uhr (Preis +0,96 %): -0,06 % -> -1,02 %  (Short-Covering)
--
-- Gleiche Signatur und gleiches Rueckgabeschema wie vorher: Frontend und
-- Typen bleiben unveraendert. Jede Boerse zaehlt in ihren eigenen Coins
-- (aktueller Stand: alle Boersen in BTC, USD je Einheit ~ Preis). Kein
-- Schreibzugriff, keine neue Tabelle, kein zusaetzliches Wachstum.
create or replace function public.get_oi_hourly(p_hours integer default 12)
returns table (hour_start timestamptz, change_pct numeric, exchanges integer)
language sql
stable
set search_path to 'public'
as $$
  with s as (
    select date_trunc('hour', timestamp_utc) as h, exchange,
           (array_agg(open_interest order by timestamp_utc desc))[1] as oi
    from public.market_snapshots
    where symbol = 'BTCUSDT' and status = 'ok' and open_interest is not null and open_interest > 0
      and timestamp_utc >= date_trunc('hour', now()) - make_interval(hours => least(greatest(p_hours, 1), 48))
    group by 1, 2
  )
  select cur.h,
         round((sum(cur.oi) / nullif(sum(prev.oi), 0) - 1) * 100, 3),
         count(*)::integer
  from s cur
  join s prev on prev.exchange = cur.exchange and prev.h = cur.h - interval '1 hour'
  group by cur.h
  order by cur.h;
$$;

-- Rechte wie in der Ursprungsmigration (Aufruf aus dem Browser).
revoke execute on function public.get_oi_hourly(integer) from public;
grant execute on function public.get_oi_hourly(integer) to anon, authenticated, service_role;
