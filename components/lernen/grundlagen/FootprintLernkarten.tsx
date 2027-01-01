"use client";

import { useState } from "react";
import { ToolBox } from "./ui";

// Interaktive Lernkarten zu einem echten Beispiel (BTCUSDT Perp, 29.–31.12.2026):
// erst den 4h-Footprint lesen, dann in die 1h-Kerzen hineinzoomen. Eigenstaendige
// statische Seite (public/lernen/footprint-lernkarten.html, keine Daten, keine
// Abfragen), wird erst beim Oeffnen geladen.

const SRC = "/lernen/footprint-lernkarten.html";

export default function FootprintLernkarten() {
  const [open, setOpen] = useState(false);

  return (
    <ToolBox title="Lernkarten · 4h-, 1h- und 15m-Footprint lesen">
      <p className="text-xs text-text-muted leading-relaxed">
        Ein echtes Beispiel Schritt für Schritt: erst die 4h-Kerzen (Datenqualität, Ausbruch, Docht, gefangene Käufer),
        dann dieselbe Bewegung auf 1h und 15m. Mit Klick weiter oder automatisch in drei Tempostufen, dazu fünfzehn Selbsttests.
        Lernübung, keine Anlageberatung.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="rounded-md border border-accent/40 bg-accent/10 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/15"
        >
          {open ? "Lernkarten schliessen" : "Lernkarten öffnen"}
        </button>
        <a
          href={SRC}
          target="_blank"
          rel="noopener"
          className="rounded-md border border-border px-3 py-1.5 text-xs text-text-muted hover:text-text"
        >
          In neuem Tab (Vollbild)
        </a>
      </div>
      {open && (
        <iframe
          title="Footprint-Lernkarten"
          src={SRC}
          loading="lazy"
          className="w-full rounded-md border border-border bg-bg"
          style={{ height: "min(46rem, 80dvh)" }}
        />
      )}
    </ToolBox>
  );
}
