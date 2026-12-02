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

## Phase 2 und 3 — Abgleich mit Levels und Push (Plan, 02.12.2026)

Phase 1 ist live (01.12.2026, Tabelle `radar_signals`, erster echter Punkt
BTCUSDT 1h um 03:00 UTC). Phase 2 und 3 bauen auf dem bestehenden
**Setup-Rechner** auf (`lib/setupEngine.ts`, `app/api/setup/push/route.ts`)
und erfinden keine zweite Level-Logik.

### Entscheidungen (Toby, 02.12.2026)

- **Zeitebenen:** Push nur für **1h und 4h**. 5m, 15m und 1d werden gespeichert
  und abgeglichen, lösen aber keine Push aus.
- **Level-Treffer:** Kurs im Cluster oder höchstens **0,3 %** daneben (gleiche
  Regel wie `AT_CLUSTER_PCT` im Setup-Rechner). Levels sind Tobys Zeichnungen
  aus AutarkTrade (Zonen, Linien, AVWAP), Wochen- und Monats-VWAP und
  EMA 50/200. Die Seite muss zum Cluster passen (Long an Unterstützung,
  Short an Widerstand, Rolle nach Herkunft des Kurses wie im Rechner).
- **Kontext:** **Immer pushen** bei Signal am Level. Der Text nennt Belege
  x/10, Gegenwind und Vetos des Setup-Rechners. Toby entscheidet, auch
  Treffer gegen den Kontext kommen an (er sieht, dass sie dagegen laufen).
- **Ruhezeit** 23:00–06:00 Schweizer Zeit wie beim Setup-Push: kein Push,
  der Treffer wird gespeichert und im Tagesplan sichtbar.

### Bauweise

1. **Migration:** `radar_signals` bekommt `checked_at`, `level_hit` (jsonb:
   Cluster-Bereich, Namen der Levels, Abstand in %, Belege, Gegenwind, Vetos),
   `pushed` (boolean). Wachstum unverändert klein.
2. **Neue Route `POST /api/setup/radar`** (Bearer `CRON_SECRET`, in
   `SERVICE_ROLE_BEARER_PATHS` eintragen). Die Dateneingabe des Setup-Push
   (`get_setup_inputs`, Poll-Bundle) wird in eine gemeinsame Funktion
   herausgezogen, damit beide Routen dasselbe rechnen.
   - Holt unverarbeitete BTCUSDT-Signale (`checked_at is null`).
   - Rechnet `evaluateSetup` mit `price` = Preis des Signals (Schlusskurs
     der Signalkerze) statt des letzten 15m-Schlusses.
   - Sucht die Idee der Signalseite, die `atCluster` ist. Trifft sie, wird
     `level_hit` gesetzt und (nur 1h/4h, nicht in der Ruhezeit) EINE Push
     über `sendReportPush` gesendet, Art `radar`.
   - Sperre: dieselbe Seite am selben Cluster höchstens alle 6 Stunden
     (Regel von `alreadyPushed`).
   - Setzt `checked_at` immer, auch ohne Treffer. Ein Signal wird nie zweimal geprüft.
3. **Auslöser ohne Takt:** Ein Datenbank-Trigger auf `radar_signals` (INSERT)
   ruft die Route per `net.http_post` auf (CRON_SECRET aus dem Vault, wie
   `setup-push-every-15-min`). Nur bei einem Signal, also wenige Aufrufe pro Tag.
   Kein neuer 5-Minuten-Takt, damit das Log-Kontingent unberührt bleibt.
   Fällt ein Aufruf aus, bleibt `checked_at` leer; der bestehende
   15-Minuten-Setup-Push ruft zusätzlich die Nachprüfung unverarbeiteter
   Signale der letzten 2 Stunden auf.
4. **Push-Text:** «Radar Long 1h (gross) · Zone 58'960–59'531». Danach Preis,
   Cluster mit Namen der Levels, Belege x/10, Gegenwind und Vetos. Die
   Ausstiegsregel (`EXIT_RULE_TEXT`) wird wie beim Setup-Push angehängt.
5. **Anzeige:** Die Radar-Signale der letzten Tage im Tagesplan (zusammen mit
   den AutarkTrade-Alarmen), mit Markierung «am Level» oder «kein Level».

### Nicht in Phase 2

- Die Bewertung im Setup-Rechner (Momentum-Beleg aus RSI) bleibt unverändert.
  Der Radar ist ein eigener Auslöser, kein Beleg. Ob er als Beleg zählen soll,
  entscheidet die Auswertung in Phase 4, nicht die Meinung.
- 4h-BOS-Niveau der Anleitung als Level: kein Teil des Setup-Rechners.
  Möglich später über `lib/swingDetection.ts`, nach den ersten Wochen.
- Andere Coins als BTC.

### Tests

- Reine Funktion für den Abgleich (Signal + Ideen → Treffer/kein Treffer),
  Vitest im Muster von `setupPush.test.ts`. Fälle: Long an Unterstützung,
  Short am Widerstand, Signal ohne Level, Gegenrichtung, Sperre 6 h,
  Ruhezeit, 5m-Signal speichert ohne Push.
- Live-Test mit dem nächsten echten 1h-Punkt, danach Vergleich der Zeile
  in `radar_signals` mit der Push.

### Aufwand und Budget

- Datenbank: 3 Spalten, weiterhin unter 1 MB pro Monat.
- Log-Kontingent: je Signal 3 Anfragen (Eingaben, Poll-Bundle, Prüfung) plus
  Push, bei etwa 5 Signalen pro Tag unter 100 Einträge pro Monat zusätzlich.
- Aufwand: eine Session für Migration, Route und Abgleichsfunktion, eine
  kurze für den Tagesplan.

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
