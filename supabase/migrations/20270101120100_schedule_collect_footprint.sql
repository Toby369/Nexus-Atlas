-- Zeitplan fuer collect-footprint: alle 15 Min, versetzt um 2 Min, damit das
-- Fenster sicher abgeschlossen ist (:02, :17, :32, :47).
-- Log-Kontingent: je Lauf 1 Edge-Aufruf + 1 Lese-Abfrage + je fehlendem Fenster 1
-- Schreibzugriff = ca. 3-4 Eintraege, also ca. 300-400 pro Tag (~10'000 pro Monat).
-- Erst aktivieren, nachdem die Funktion deployt und einmal von Hand getestet ist.
select cron.schedule(
  'collect-footprint-every-15-min',
  '2,17,32,47 * * * *',
  $$
  select net.http_post(
    url := 'https://cpktesxmbqrzpsurntul.supabase.co/functions/v1/collect-footprint',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);
