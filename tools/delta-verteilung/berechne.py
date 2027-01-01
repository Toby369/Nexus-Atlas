#!/usr/bin/env python3
"""Berechnet die Delta-Verteilung fuer lib/deltaStrength.ts neu.

Liest NUR oeffentliche Binance-Daten (data.binance.vision, Futures UM, BTCUSDT,
5m-Klines), schreibt nichts in die Datenbank und nichts auf die Platte ausser
einem temporaeren Cache-Ordner. Nur Python-Standardbibliothek.

Aufruf (Beispiel, der Stand von 12/2026):
    python3 tools/delta-verteilung/berechne.py --von 2026-06-01 --bis 2026-12-27

Es werden nur vollstaendige Fenster auf dem UTC-Raster gezaehlt (15m: 3 Kerzen,
1h: 12 Kerzen, 4h: 48 Kerzen). Δ % = (2 * Taker-Kauf - Volumen) / Volumen * 100, ausgewertet
wird der Betrag |Δ %|. Perzentile mit linearer Interpolation (wie numpy).
Die Ausgabe ist ein Textbaustein, der in lib/deltaStrength.ts eingesetzt wird;
Datum und Kerzenzahl dort im Kopfkommentar mitziehen.
"""

from __future__ import annotations

import argparse
import csv
import io
import sys
import urllib.error
import urllib.request
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

BASE = "https://data.binance.vision/data/futures/um"
SYMBOL = "BTCUSDT"
INTERVAL_MS = 300_000  # 5m
WINDOWS = {"15m": 900_000, "1h": 3_600_000, "4h": 14_400_000}
PERCENTILES = (50, 75, 90, 95, 99)


def holen(url: str, cache: Path) -> bytes | None:
    ziel = cache / url.rsplit("/", 1)[1]
    if ziel.exists():
        return ziel.read_bytes()
    try:
        with urllib.request.urlopen(url, timeout=60) as r:
            daten = r.read()
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise
    ziel.write_bytes(daten)
    return daten


def zeilen(zip_bytes: bytes):
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as z:
        with z.open(z.namelist()[0]) as f:
            for r in csv.reader(io.TextIOWrapper(f, encoding="utf-8")):
                if r and r[0].isdigit():
                    # open_time, ..., volume (5), ..., taker_buy_base_vol (9)
                    yield int(r[0]), float(r[5]), float(r[9])


def tage(von: date, bis: date):
    d = von
    while d <= bis:
        yield d
        d += timedelta(days=1)


def lade(von: date, bis: date, cache: Path) -> dict[int, tuple[float, float]]:
    kerzen: dict[int, tuple[float, float]] = {}
    d = von
    while d <= bis:
        ende_monat = (d.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)
        if d.day == 1 and ende_monat <= bis:
            url = f"{BASE}/monthly/klines/{SYMBOL}/5m/{SYMBOL}-5m-{d:%Y-%m}.zip"
            daten = holen(url, cache)
            if daten is not None:
                for t, v, tb in zeilen(daten):
                    kerzen[t] = (v, tb)
                d = ende_monat + timedelta(days=1)
                continue
        url = f"{BASE}/daily/klines/{SYMBOL}/5m/{SYMBOL}-5m-{d:%Y-%m-%d}.zip"
        daten = holen(url, cache)
        if daten is None:
            print(f"  Tag fehlt: {d}", file=sys.stderr)
        else:
            for t, v, tb in zeilen(daten):
                kerzen[t] = (v, tb)
        d += timedelta(days=1)
    return kerzen


def perzentil(sortiert: list[float], p: float) -> float:
    k = (len(sortiert) - 1) * p / 100
    lo = int(k)
    hi = min(lo + 1, len(sortiert) - 1)
    return sortiert[lo] + (sortiert[hi] - sortiert[lo]) * (k - lo)


def fenster(kerzen: dict[int, tuple[float, float]], breite_ms: int):
    n = breite_ms // INTERVAL_MS
    start = min(kerzen) // breite_ms * breite_ms
    ende = max(kerzen)
    t = start
    while t <= ende:
        teil = [kerzen.get(t + i * INTERVAL_MS) for i in range(n)]
        if all(x is not None for x in teil):
            vol = sum(x[0] for x in teil)
            kauf = sum(x[1] for x in teil)
            if vol > 0:
                yield vol, (2 * kauf - vol) / vol * 100
        t += breite_ms


def main() -> int:
    heute = datetime.now(timezone.utc).date()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--von", type=date.fromisoformat, default=heute - timedelta(days=210))
    ap.add_argument("--bis", type=date.fromisoformat, default=heute - timedelta(days=1))
    ap.add_argument("--cache", type=Path, default=Path("/tmp/delta-verteilung-cache"))
    args = ap.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)

    print(f"Lade {SYMBOL} 5m, {args.von} bis {args.bis} (Binance Futures UM) ...", file=sys.stderr)
    kerzen = lade(args.von, args.bis, args.cache)
    print(f"{len(kerzen)} 5m-Kerzen geladen.\n", file=sys.stderr)

    print(f"// Binance Perp {SYMBOL}, {args.von:%d.%m.%Y}–{args.bis:%d.%m.%Y}")
    print("export const DELTA_DISTRIBUTION: Record<DeltaTimeframe, DeltaDistribution> = {")
    for name, ms in WINDOWS.items():
        daten = list(fenster(kerzen, ms))
        if not daten:
            print(f"Keine vollstaendigen {name}-Fenster.", file=sys.stderr)
            return 1
        betraege = sorted(abs(d) for _, d in daten)
        vols = sorted(v for v, _ in daten)
        p = {q: perzentil(betraege, q) for q in PERCENTILES}
        median_vol = round(perzentil(vols, 50))
        felder = ", ".join(f"p{q}: {p[q]:.1f}" for q in PERCENTILES)
        print(f'  "{name}": {{ {felder}, medianVolume: {median_vol} }}, // {len(daten)} Kerzen')
    print("};")
    return 0


if __name__ == "__main__":
    sys.exit(main())
