# Momentum Radar mit Nexus koppeln — Plan (01.12.2026)

Toby nutzt in AutarkTrade den Indikator «Momentum» samt Box «Momentum Radar»
(Anleitung: «Momentum Radar – lesen und benutzen»). Der Radar sagt, **wann**
der Schwung kippt, nicht **wo**. Das Wo liefern Levels. Nexus hat die Levels
schon (Zonen, Zeichnungen, VWAP). Ziel: Nexus meldet, wenn ein Radar-Signal
auf ein Level trifft.

## Ausgangslage im Repo

- **Rollen (Beschluss 21.11.2026):** Annäherung und Eintritt in eine Zone
  meldet AutarkTrade, Nexus nur Ergebnisse (`supabase/functions/_shared/zoneAlarmCore.ts`).
- **Eingang:** `webhook-autark` nimmt Alarme an (`quelle`, `regel`, `symbol`,
  `meldung`, `daten`) und schreibt sie in `autark_alarms`. Radar-Signale
  kommen dort heute nicht an.
- **Levels:** `own_zones` (Sync alle 5 Min.), `autark_drawings` (inkl. AVWAP).
- **Push:** `send-state-change-push` (alle 15 Min., Dedupe über `push_messages`).
- **Einschränkung:** Der Zonen-Alarm rechnet nur BTCUSDT (Binance-Kerzen).
  Der Radar läuft auch auf AVAX, BNB u. a.
- **Leitplanke:** An AutarkTrade wird kein Code geändert
  (`AUTARK-NEXUS-PLAN_2026-10-28.md`).

## Schritt 0 — Wie kommt das Signal heraus?

Offen, bestimmt alles Weitere. Drei Wege:

- **A:** Der Radar-Punkt kann in AutarkTrade einen Alarm auslösen, der über
  den Webhook läuft. Ereignisbasiert, kaum Log-Last.
- **B:** Der Indikator legt Werte in `autarktrade.db` ab. `autark_sync.py`
  liest sie nur lesend mit aus.
- **C:** Weder noch. Dann Mouses007 fragen oder zurückstellen. Radar in
  Nexus nachrechnen wird nicht empfohlen (doppelte Logik, abweichende
  Signale, mehr Abfragen und Speicher).

Prüfliste und Ergebnis: siehe unten, Abschnitt «Ergebnis Schritt 0».

## Phase 1 — Signale empfangen und speichern

- Tabelle `radar_signals`: Zeit, Symbol, Zeitebene, Richtung, gross/klein,
  Urteil (LONG SUCHEN / SHORT SUCHEN / ABWARTEN), Rohdaten.
- Aufbewahrung 30 Tage (pg_cron), RLS, GRANTs und `revoke` in derselben
  Migration (siehe CLAUDE.md). Wachstum: unter 1 MB pro Monat.
- Weg A: `webhook-autark` verzweigt auf die Radar-Regel. Weg B: Erweiterung
  des Syncs. Tests im Muster der `lib/*.test.ts`.

## Phase 2 — Mit Levels abgleichen

- Beim Eingang prüfen: liegt der Kurs in einer Zone, am VWAP/AVWAP oder am
  4h-BOS-Niveau? Toleranz in Prozent oder ATR, später nachjustierbar.
- Kontext-Ampel nach Schritt 3 der Anleitung: VWAP-Seite, übergeordneter
  Trend, Geldfluss, Futures-getrieben.
- Ergebnis in `radar_signals` mitspeichern.
- Für andere Coins als BTC fehlen Kerzen und Geldfluss pro Symbol. Erst
  klären, welche Coins Toby handelt.

## Phase 3 — Push nur bei Treffer

- Push nur bei Signal **und** Level-Treffer, z. B. «Radar Long AVAX 1h
  (gross) an Zone 24,10–24,40. Kontext: VWAP dagegen, Geldfluss −28».
- Dedupe pro Signal und Level. Orange Raute und ABWARTEN lösen nie aus.
- Später optional eine zweite Meldung für den Ausstieg (Gegenpunkt,
  Divergenz, Geldfluss dreht).
- Ereignisbasiert am Webhook, nicht im Takt: kaum zusätzliche REST-Anfragen.

## Phase 4 (optional) — Erfolgsmessung

- Signal und Level einfrieren, später nach 1h/4h/24h messen, mit
  Kontrollgruppe, unter vier Fällen grau (Muster `AUTARK-BAUWEISE-FUER-NEXUS`).
- Frage: Ist «Signal am Level» besser als «Signal im Nirgendwo»?

## Budget

- Datenbank: unter 1 MB pro Monat (weit unter der 400-MB-Marke).
- Log-Kontingent: praktisch neutral, solange ereignisbasiert.
- Aufwand: Phase 1 und 2 je eine kleine Session, Phase 3 danach.

## Risiken

- Weg C kippt das Ganze.
- Toleranz zu eng oder zu weit: wirkungslose oder zu seltene Pushes.
- Mehrere Coins brauchen Kontextdaten, die Nexus heute nur für BTC hat.

## Ergebnis Schritt 0

_Noch offen._ Hier eintragen: Weg (A/B/C), Beleg (Einstellungsseite, Code-Stelle
oder Antwort von Mouses007), Datum.
