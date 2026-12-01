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

Ergebnis: Weg A ist möglich, siehe unten, Abschnitt «Ergebnis Schritt 0».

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
- **Umfang: nur BTCUSDT** (Toby handelt aktuell nur BTC, 01.12.2026). Nexus
  hat dafür Kerzen, Positionierung, Spot-/Perp-Flow und Marktzustand schon.
  Signale anderer Symbole werden gespeichert, aber nicht ausgewertet und
  lösen keine Push aus. Weitere Coins sind später ein eigener Schritt.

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
- Entfällt bei BTC-only: Kontextdaten für andere Coins (hat Nexus nur für BTC).
  Der Momentum-Alarm in AutarkTrade sollte auf BTCUSDT begrenzt werden, damit
  keine unnötigen Webhook-Aufrufe entstehen.

## Ergebnis Schritt 0

**Weg A ist möglich (01.12.2026), ohne Änderung an AutarkTrade.** Beleg:
Quellcode AutarkTrade 4.4.5 (`github.com/Mouses007/autarktrade`, öffentlich).

- AutarkTrade hat einen eigenen Chart-Alarm **«Momentum»** (Art `momentum`,
  `server/chart-alarm-momentum.js`, eingebunden in `server/chart-alarme.js`).
  Er meldet die Signalpunkte des Radars (`momentum-radar.js`): «nur grosse»
  oder «grosse und kleine», optional nur Long oder Short, optional nur mit
  Divergenz. Pro Symbol oder pro Watchlist, in mehreren Zeiteinheiten
  (5m, 15m, 1h, 4h, 1d, 1w).
- Regeln des Alarms: nur geschlossene Kerzen, nur die jüngste Kerze, eine
  Kerze meldet nur einmal, nicht später als 10 Min. nach Kerzenschluss.
  Der Takt läuft alle 15 s, fragt aber nur ab, wenn eine Kerze geschlossen hat.
- Der Alarm läuft über dieselbe Zustellung wie alle Chart-Alarme, also auch
  über den Webhook-Kanal. Gesendet wird (`stelleMeldungZu`):
  `{quelle: "chart", regel: "chartAlarm", schwere: "warnung", meldung, ts,
  daten: {alarmId, art: "momentum", symbol, treffer: [{symbol, markt, tf,
  seite, stark, divergenz, w, preis}]}}`.
  `symbol` ist nur bei genau einem Treffer gesetzt, sonst leer. Die
  Auswertung muss deshalb **`daten.treffer`** lesen, nicht `daten.symbol`
  (das ist, was `webhook-autark` heute für `symbol` und `preis` nutzt;
  `preis` und `niveau` fehlen bei Momentum auf oberster Ebene).
- Bei gebündelten Treffern steht im Feld `symbol` des Webhook-Rumpfs
  «Momentum» (Platzhalter von AutarkTrade).
- Der Webhook-Kanal braucht eine Mindest-Schwere von höchstens `warnung`,
  sonst kommt der Alarm nicht durch.

**Konsequenzen für die Phasen:**
- Phase 1 braucht keine Änderung in AutarkTrade und kein Auslesen der
  Datenbank. `webhook-autark` muss `art: "momentum"` erkennen und aus
  `daten.treffer` je Treffer eine Zeile in `radar_signals` schreiben.
- Schon heute landet ein Momentum-Alarm als Roheintrag in `autark_alarms`
  und im Tagesplan, sobald Toby in AutarkTrade einen anlegt. Das ist der
  schnelle Test, ob die Verbindung steht.
- Was der Alarm **nicht** mitliefert: Kontext (VWAP-Seite, Trend, Geldfluss,
  Kopfzeilen-Urteil) und Level. Das ergänzt Nexus in Phase 2. Der Radar wird
  nicht nachgerechnet.
- Die Alarmbedingung entscheidet in AutarkTrade, welche Punkte überhaupt
  ankommen (z. B. nur grosse). Die Grenzlinie ±50 gilt wie im Chart
  (`momentumGrenze`).

**Test für Toby (5 Min.):** In AutarkTrade einen Chart-Alarm der Art
«Momentum» auf eine Watchlist oder ein Symbol legen (z. B. 5m, «grosse und
kleine», Push an), Webhook-Kanal mit Schwere «warnung» einschalten, warten
bis ein Punkt kommt. Danach prüfen, ob der Eintrag unter «Alarme aus
AutarkTrade» im Tagesplan erscheint.
