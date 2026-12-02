-- Radar-Signal am Level (Toby 02.12.2026, docs/research/RADAR-NEXUS-PLAN_2026-12-01.md,
-- Phase 2 und 3). Die Route POST /api/setup/radar prueft jedes neue Signal gegen die
-- Cluster des Setup-Rechners und traegt das Ergebnis hier ein.
--   checked_at  Stempel der Pruefung (null = noch offen)
--   level_hit   {hit:false} oder {hit:true, lo, hi, levels[], score, max, against[], vetos[], verdict}
--   pushed      Push wurde gesendet
--   push_skip   warum keine Push: zeitebene | ruhezeit | zu_spaet | gesperrt
-- Bestehende Zeilen gelten als geprueft (sie kamen vor dem Abgleich).
alter table public.radar_signals
  add column checked_at timestamptz,
  add column level_hit jsonb,
  add column pushed boolean not null default false,
  add column push_skip text;
update public.radar_signals set checked_at = received_at where checked_at is null;
create index radar_signals_unchecked_idx on public.radar_signals (received_at) where checked_at is null;

-- Auslöser ohne Takt: nach jedem INSERT (eine Anweisung = ein Aufruf, auch bei mehreren
-- Treffern) ruft die Datenbank die Vercel-Route auf. CRON_SECRET aus dem Vault wie bei
-- setup-push-every-15-min. Ein Fehler hier darf den INSERT nie verhindern; fehlt der
-- Aufruf, holt die Nachpruefung im 15-Minuten-Setup-Push das Signal innerhalb von 2 Stunden nach.
create or replace function public.radar_signals_notify()
returns trigger
language plpgsql
security definer
set search_path = public, vault, net
as $$
begin
  begin
    perform net.http_post(
      url := 'https://nexus-atlas-zeta.vercel.app/api/setup/radar',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'CRON_SECRET')
      ),
      timeout_milliseconds := 30000
    );
  exception when others then
    raise warning 'radar_signals_notify: %', sqlerrm;
  end;
  return null;
end;
$$;
revoke execute on function public.radar_signals_notify() from public, anon, authenticated;

create trigger radar_signals_notify
  after insert on public.radar_signals
  for each statement execute function public.radar_signals_notify();
