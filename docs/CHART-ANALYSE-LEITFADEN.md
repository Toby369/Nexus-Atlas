# Chartanalyse-Leitfaden für Toby

Stand 29.11.2026. Diese Datei sagt einer Claude-Sitzung, wie Toby Charts liest, welche
Nexus-Daten sie dafür abfragt und wie die Auswertung aussehen soll. Die Regeln stammen aus
gemeinsamen Chartanalysen und werden gemeinsam mit Toby weiterentwickelt: neue Regeln hier
ergänzen, überholte streichen.

## 1. Ton und Form

- Antwort immer auf Deutsch (siehe `CLAUDE.md`), kurz, mit Tabelle und konkreten Levels.
- Zu jeder Idee: Auslöser, Stop/Ungültig-Marke, Ziele und das Chance-Risiko **bis zum ersten Ziel**.
- Zum Schluss: „Das ist nur eine Chart-Einschätzung, keine Anlageberatung.“ Toby entscheidet, es gibt keine Kauf- oder Verkaufsbefehle.
- Preise, die aus einem Screenshot abgelesen sind, als „abgelesen“ kennzeichnen. Fehlt etwas (z. B. Volumen im Bild), nachfragen.
- Nicht annehmen, dass Toby in einem Trade ist. Fragen (Einstieg, Stop, Grösse). Hypothetische Trades („wäre ich short gegangen“) mit Zeit, Einstieg, Stop und Zielen festhalten und später mit `candles` (1m/5m) auswerten.
- Zeigt der Chart, dass eine frühere Aussage falsch war, offen korrigieren.

## 2. Datenzugriff (nur lesen)

Supabase-Projekt `cpktesxmbqrzpsurntul` (NEXUS Project). Nur `select`, nichts schreiben oder löschen
(Regeln zu Speicher und Rechten stehen in `CLAUDE.md`). Zeitstempel sind UTC, die Anzeige von Toby ist
meist MEZ (UTC+1). Immer den Zeitstempel der Daten nennen.

| Tabelle | Wichtige Spalten | Wofür |
|---|---|---|
| `market_snapshots` | `timestamp_utc`, `exchange`, `last_price`, `open_interest_usd`, `funding_rate`, `status` | Preis, Open Interest, Funding je Börse (binance, bybit, okx, bitget, bitunix, pionex). `funding_rate` ist ein Faktor, `×100` = Prozent je 8 h. Nur `status='ok'`. |
| `positioning_snapshots` | `global_account_long_short_ratio`, `top_trader_position_long_short_ratio` (nur Binance), `taker_buy_sell_ratio` | Long/Short-Verhältnis der Konten, Top-Trader, Taker. |
| `market_features` | `interval` (`1h`,`4h`,`1d`), `candle_open_time`, `close_price`, `ema_20/50/200`, `rsi_14`, `macd_line`, `macd_signal` | Indikatoren je Zeitrahmen. **Keine EMA21**, bei Bedarf aus `candles` rechnen (`alpha = 2/22`). |
| `candles` | `exchange='binance'`, `symbol`, `interval` (1m bis 1w), `open_time`, OHLC, `volume` | Kerzen, Ausgangspunkt für alle Level und Auswertungen. |
| `options_snapshots` | `atm_iv`, `iv_30d`, `skew_30d`, `put_call_oi_ratio`, `max_pain_strike`, `near_expiry` | Optionsmarkt. |
| `term_basis_snapshots` | `basis_pct`, `basis_annualized_pct`, `instrument` | Terminkurve (Future gegen Spot). |
| `sentiment_snapshots` | `value`, `classification` | Fear & Greed (alternative.me). |
| `onchain_snapshots` | `metric`, `label`, `value`, `change_pct` | Onchain-Kennzahlen, mehrere Metriken: je `metric` den letzten Wert nehmen. |
| `spot_market_snapshots`, `macro_snapshots` | siehe `supabase/schema/tables.sql` | Spot-Taker, Makrodaten. |

Muster für die letzten Werte:

```sql
-- Preis, OI, Funding je Börse (letzter Stand)
select exchange, timestamp_utc, last_price, round(open_interest_usd/1e6) oi_mio,
       round((funding_rate*100)::numeric,4) funding_pct
from public.market_snapshots
where symbol='BTCUSDT' and status='ok'
  and timestamp_utc = (select max(timestamp_utc) from public.market_snapshots where status='ok')
  and exchange in ('binance','bybit','okx','bitget');

-- Indikatoren je Zeitrahmen (letzte Kerze)
select interval, candle_open_time, close_price, ema_20, ema_50, ema_200, rsi_14, macd_line, macd_signal
from public.market_features f
where symbol='BTCUSDT' and interval in ('1h','4h','1d')
  and candle_open_time = (select max(candle_open_time) from public.market_features
                          where symbol='BTCUSDT' and interval=f.interval);

-- Kerzen
select interval, open_time, open, high, low, close, volume
from public.candles
where exchange='binance' and symbol='BTCUSDT' and interval='4h'
order by open_time desc limit 12;

-- Sonstige: jeweils die letzte Zeile
select * from public.options_snapshots order by id desc limit 1;      -- ebenso term_basis_snapshots, sentiment_snapshots
select * from public.positioning_snapshots where symbol='BTCUSDT' and status='ok' order by timestamp_utc desc limit 8;
```

Immer auch den Wert von vor 24 h (OI, Preis, Long/Short) holen, wenn es um Veränderung geht.

## 3. Tobys Regeln für Charts

**Bestätigung**
- Bestätigt ist, was per **Close (Body)** passiert, nicht per Docht. Ein Docht durch ein Level mit Close zurück auf der alten Seite ist ein **Sweep**, kein Bruch.
- **CHoCH** = Close über das letzte Lower High (bzw. unter das letzte Higher Low). Eine Zone ist kein CHoCH, sie ist Widerstand bzw. BOS-Level. In einer Spanne sind BOS/CHoCH-Labels unscharf.
- Beschriftungen sagen, **was passieren muss** („Close darüber und Retest hält“), nicht nur ein Schlagwort.

**Zonen und Level zeichnen**
- Zone = **Close bis Wick-Tief der Kerze, die das Level gesetzt hat**, nicht bis zum tiefsten Docht. Tiefere Dochte als **eigene Linie** (Sweep-Linie) mit Rolle beschriften.
- Eine Zone wird nicht an den Preis angepasst. Anpassen nur bei **neuer Information** (neue Reaktion, neues Swing-Tief/-Hoch). Alte Fassung **ausblenden statt löschen**, Datum in den Namen.
- Höchstens etwa **5–7 Marken** pro Chart, nur Level, die eine Entscheidung ändern (Trigger, Ungültig-Marke, Ziel). Marken je Zeitrahmen zeigen (15m-Marken nicht im 1h/4h).
- **Dynamische Linien (VWAP, EMA) nicht als feste Zone zeichnen.** Die Zone bleibt stehen, die VWAP wandert. Die Linie selbst benutzen.

**Trendlinien**
- Zwei Arten: **Close-/Body-Linie** (Schlusskurse bzw. Body-Ränder) ist die **Entscheidungslinie**, **Wick-Linie** (Extreme) ist der **äussere Rand** und zeigt Liquidität (Sweeps). Beide zusammen ergeben einen Kanal mit Toleranz.
- Je Zeitrahmen: **1d** Close-Linie als Hauptlinie plus Wick-Linie als Rand. **4h** Close-Linie als Hauptlinie, Wick-Linie nur bei mindestens 2–3 Berührungen. **1h** nur Close-Linie (nur für Timing), keine Wick-Linie, zu viel Rauschen.
- **Bruch zählt im Zeitrahmen der Linie:** Eine 4h-Linie bricht per 4h-Close, nicht per 1h-Close. Ein Docht über die Wick-Linie ist ein Sweep, Bruch erst per Close, dann nach Möglichkeit mit Retest.
- Zeichnen: mindestens 2 Berührungen, ab 3 bestätigt. Linien nicht zurechtbiegen, damit sie alles treffen. Über Monate die **Log**-Skala nutzen, sonst stimmt die Steigung nicht. Welche Linie der Preis häufiger respektiert hat, behalten (Prüfung im Chart, keine feste Regel).
- Optik: Close durchgezogen, Wick gestrichelt. Pro Zeitrahmen eine Farbe und Dicke (1d dick, 4h mittel, 1h dünn). Eine 1h-Linie ausblenden, wenn eine 4h-Linie dasselbe sagt.
- Beschriftung nach dem Schema **„[ZR] [Typ] [Richtung] ([Rolle]): Bedingung“**, z. B. `4h Close ↘ (Widerstand): 4h-Close darüber = Bruch`, `4h Wick ↗ (Rand): Docht darunter = Sweep, Bruch erst per Close`, `1d Close ↗ (Support): Tages-Close darunter = Bruch`.

**Level-Qualität**
- Entscheidend sind **Ursprung** (echtes Swing-Tief/-Hoch), **Konfluenz** (Fib, VWAP, EMA) und **exakte Reaktionen**, nicht die Zahl der Durchbrüche.
- Zustände: unberührt oder gehalten (hoch) → durchlaufen ohne Reaktion (**geschwächt, nicht tot**) → zurückerobert (Kandidat, aktiv erst nach neuer Reaktion) → nach neuer Reaktion wieder aktiv.
- **Flip-Level:** Ein Level, das gebrochen (Close auf der anderen Seite) und danach zurückerobert wurde, wird nach einem Retest wieder zum Support (bzw. Widerstand).
- **News-/Ereigniskerzen** (hohes Volumen, Spike, sofortige Umkehr, z. B. 23.11.2026, 4h-Kerze mit ca. 6-fachem Volumen) sind **keine Strukturpunkte**. Level aus den Kerzen davor und danach ableiten, Kerze am Chart notieren.

**Einstiege**
- Level = Linie (Signal), Zone = Puffer. Einstieg erst mit **Bestätigung** (Docht in die Zone, 15m-Close darüber bzw. darunter, höheres Tief), kein blindes Limit. Bleibt der Retest aus, nicht hinterherlaufen.
- Long nur mit Bestätigung. Short nur über Retest und Abweisung, **nicht mitten in der Spanne**.
- Stop aus der Struktur (unter Sweep-Tief, über Docht). Plane **grosszügig**: Am 25.11.2026 ging der Docht bis ca. 57.270 und hätte einen Stop bei 57.700 ausgelöst.
- Positionsgrösse = Risiko ÷ Stop-Abstand, Hebel niedrig, Isolated Margin. Sagt das Chance-Risiko bis zum ersten Ziel unter 1:1, ist der Einstieg zu früh.
- **Wochenende:** dünne Liquidität (Tagesvolumen ca. ein Drittel), mehr Dochte und Fehlausbrüche, Signale weniger verlässlich. Freitag über Teilgewinn oder engeren Stop nachdenken.

## 4. Auswertungsraster (Tabelle für Toby)

Spalten: Bereich, Daten, Lesart. Reihenfolge nach Gewicht:

| Bereich | Was prüfen | Lesart / Gewicht |
|---|---|---|
| **Chart und Trend** | Preis zu EMA 20/50/200 (1h, 4h, 1d), RSI, MACD, Struktur, Level-Reaktionen | **hoch** |
| **Positionierung** | Long/Short-Konten, Top-Trader, Funding, OI-Veränderung | **hoch.** Viele Long-Konten = kontraindikativ bärisch. OI steigt mit dem Preis = neu aufgebaute Hebel-Positionen. Ein Flush ohne OI-Rückgang heisst, die Longs sind nicht abgebaut. Funding extrem ab ca. ±0,03 % je 8 h, „leicht positiv“ ist neutral. |
| **Optionen** | IV (erwartete Tagesbewegung ≈ IV ÷ √365), Skew (positiv = Puts teurer), Put/Call-OI, Max Pain | **mittel bis gering.** Skew ist Stimmung der Optionshändler, oft Absicherung. Put/Call-OI ist zweideutig (Covered Calls). Max Pain wirkt schwach, besonders bei Tagesverfall. Wie Nexus den Skew rechnet, ist nicht geprüft. |
| **Terminkurve** | `basis_annualized_pct` | **mittel.** Niedrig (nahe 0–5 % p. a.) = wenig Appetit auf Hebel-Longs, in Bullenphasen oft 8–15 % und mehr, negativ = Panik. |
| **Überverkauft / Sentiment** | Tages-RSI, Fear & Greed | **gering kurzfristig.** Hinweis auf Gegenbewegung, aber kein Timing. Der RSI bleibt im Abwärtstrend lange unter 30. |
| **Onchain** | z. B. Wal-Adressen | **sehr schwach.** Börsen und Verwahrer zählen mit, nur über Wochen interessant. |
| **Liquidität** | Tagesvolumen gegen Wochentage | Einschränkung der Verlässlichkeit. |

Abschluss der Antwort: **Bias** (long, short, neutral) mit Bedingungen, Widersprüche in den Daten benennen (z. B. „Extreme Fear“ bei gleichzeitig 3:1 Long-Konten), dann Plan:
Short nur über Retest bei X (Stop Y, Ziele), Long nur mit Bestätigung bei Z, dazwischen abwarten.

## 5. Referenzstände (Beispiele, Stand 29.11.2026, nicht aktuell)

BTCUSDT liegt bei ca. 59.300–60.000. Die Level zeigen, wie die Regeln angewandt wurden:

| Level | Rolle |
|---|---|
| 4h-LH 61.663 | letztes Lower High, Close darüber = minimales CHoCH |
| 62.031 und Zone 61.960–62.360 | 4h-BOS-Level, Widerstand (ex-Support) |
| 59.458,9 | 1h-Swing-Hoch, CHoCH-Bedingung am 25.11. erfüllt, danach Retest-Support |
| 58.746 | Swing-Tief vom 22.11. plus Fib 0,618, zwei exakte Reaktionen (22.11., 27.11.), gebrochen und zurückerobert (Flip-Level) |
| 58.180–58.370 | 1H-Zone (30.6.26), am 25. und 29.11. durchwickt, Closes zurück |
| 57.352 | 15m-Swing-Tief, Body-Close darunter = BOS short |
| 53.330–55.830 | Wochenzone (Wochenkerze 01.07.24: Low bis Close), Sweep-Linien 52.510 und 48.888 |
| VAH / POC / VAL ca. 65.375 / 64.805 / 63.972 | Volumenprofil, weit entfernt |

## 6. Grenzen

- Keine Orders, keine Schreibzugriffe auf die Datenbank. Daten auswerten, nicht handeln.
- Keine persönlichen Angaben von Toby in Anfragen an externe Dienste (Websuche generisch formulieren).
- Webquellen prüfen: Stimmen Preise oder Zeitpunkte nicht mit den Nexus-Daten überein, das offen sagen und den Nexus-Daten Vorrang geben.
