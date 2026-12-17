import { describe, expect, it } from "vitest";
import {
  ageDays,
  ageText,
  closesTf,
  stepIdea,
  stepIdeaRefined,
  type IdeaCandle,
  type IdeaLevels,
  type IdeaProgress,
} from "../supabase/functions/_shared/ideaCore";

const START = Date.parse("2026-12-13T06:00:00Z");
const M15 = 15 * 60_000;

/** 15m-Kerzen ab START: [open, low, high, close]. */
function candles(rows: [number, number, number, number][], start = START, step = M15): IdeaCandle[] {
  return rows.map(([open, low, high, close], i) => ({
    openTime: new Date(start + i * step).toISOString(),
    open,
    low,
    high,
    close,
  }));
}

const long: IdeaLevels = { dir: "long", entry: 79600, stop: 79000, target: 81000, invalidAt: null, invalidTf: "4h" };
const short: IdeaLevels = { dir: "short", entry: 81000, stop: 81500, target: 79700, invalidAt: null, invalidTf: "4h" };

function waiting(from = START): IdeaProgress {
  return { state: "waiting", evaluatedUntil: from, lastClose: null, triggeredAt: null, resolvedAt: null, r: null, mfeR: null };
}

const FAR = START + 30 * 86_400_000;

describe("stepIdea", () => {
  it("Ruecksetzer-Long: Einstieg, dann Ziel, ohne Zeitgrenze", () => {
    const cs = candles([
      [80000, 79900, 80100, 80000],
      [80000, 79550, 80000, 79700], // Einstieg
      [79700, 79650, 80500, 80400],
      [80400, 80300, 81050, 81000], // Ziel
    ]);
    const { progress, transitions } = stepIdea(long, waiting(), cs, FAR);
    expect(progress.state).toBe("target");
    expect(progress.triggeredAt).toBe(cs[1].openTime);
    expect(progress.r).toBe(2.33);
    expect(transitions.map((t) => t.to)).toEqual(["open", "target"]);
  });

  it("verpasst: Ziel vor dem Einstieg", () => {
    const cs = candles([
      [80000, 79900, 80500, 80400],
      [80400, 80300, 81100, 81000],
    ]);
    const { progress, transitions } = stepIdea(long, waiting(), cs, FAR);
    expect(progress.state).toBe("missed");
    expect(transitions).toEqual([{ from: "waiting", to: "missed", at: cs[1].openTime }]);
  });

  it("Ausbruchs-Einstieg ueber dem Kurs zaehlt erst, wenn der Kurs ihn erreicht", () => {
    const breakout: IdeaLevels = { dir: "long", entry: 80500, stop: 80000, target: 82000, invalidAt: null, invalidTf: "4h" };
    const cs = candles([
      [80200, 80100, 80300, 80200],
      [80200, 80150, 80600, 80550], // Einstieg von unten
    ]);
    const a = stepIdea(breakout, waiting(), cs.slice(0, 1), FAR);
    expect(a.progress.state).toBe("waiting");
    const b = stepIdea(breakout, waiting(), cs, FAR);
    expect(b.progress.state).toBe("open");
  });

  it("ungueltig nur bei einem 4h-Schluss jenseits der Marke", () => {
    const lv: IdeaLevels = { ...short, invalidAt: 81300, invalidTf: "4h" };
    // START 06:00 UTC; die 4h-Kerze schliesst um 08:00 = Kerze 07:45 (Index 7).
    const rows: [number, number, number, number][] = Array.from({ length: 8 }, () => [80500, 80400, 80900, 80600]);
    rows[3] = [80600, 80500, 80950, 80900]; // 06:45, kein 4h-Schluss
    rows[7] = [80600, 80500, 80950, 80900]; // 07:45 schliesst 08:00, aber 80900 < 81300
    expect(stepIdea(lv, waiting(), candles(rows), FAR).progress.state).toBe("waiting");
    // Ein Schluss ueber 81300 waere ein Einstieg (81000) -> Marke unter dem Einstieg testen
    const lv2: IdeaLevels = { ...short, entry: 81000, invalidAt: 80700, invalidTf: "4h" };
    const r = stepIdea(lv2, waiting(), candles(rows), FAR);
    expect(r.progress.state).toBe("invalid");
    expect(r.progress.resolvedAt).toBe(new Date(START + 7 * M15).toISOString());
    expect(closesTf(START + 7 * M15, "4h")).toBe(true);
    expect(closesTf(START + 3 * M15, "4h")).toBe(false);
  });

  it("Ausloese-Kerze: Ruecksetzer mit Ziel darin = unklar, Stop darin = Stop", () => {
    const amb = stepIdea(long, waiting(), candles([[80000, 79500, 81100, 80000]]), FAR);
    expect(amb.progress.state).toBe("ambiguous");
    const st = stepIdea(long, waiting(), candles([[80000, 78900, 80100, 79000]]), FAR);
    expect(st.progress.state).toBe("stop");
    expect(st.progress.r).toBe(-1);
  });

  it("haelt bei einer Kerzen-Luecke an und rechnet nur abgeschlossene Kerzen", () => {
    const cs = candles([[80000, 79900, 80100, 80000]]);
    const gap = candles([[80000, 79500, 80000, 79700]], START + 3 * M15);
    const r = stepIdea(long, waiting(), [...cs, ...gap], START + 4 * M15);
    expect(r.progress.state).toBe("waiting");
    expect(r.progress.evaluatedUntil).toBe(START + M15);
    // Laufende Kerze zaehlt nicht
    expect(stepIdea(long, waiting(), cs, START + M15 - 1).progress.evaluatedUntil).toBe(START);
  });

  it("Short: Einstieg, dann Stop", () => {
    const cs = candles([
      [80800, 80700, 81050, 80950],
      [80950, 80900, 81600, 81550],
    ]);
    const r = stepIdea(short, waiting(), cs, FAR);
    expect(r.progress.state).toBe("stop");
    expect(r.transitions.map((t) => t.to)).toEqual(["open", "stop"]);
  });

  it("rechnet schrittweise gleich wie am Stueck", () => {
    const cs = candles([
      [80000, 79900, 80100, 80000],
      [80000, 79550, 80000, 79700],
      [79700, 79650, 80500, 80400],
      [80400, 80300, 81050, 81000],
    ]);
    const a = stepIdea(long, waiting(), cs.slice(0, 2), FAR);
    const b = stepIdea(long, a.progress, cs, FAR);
    expect(b.progress.state).toBe("target");
    expect(b.progress.r).toBe(2.33);
  });
});

describe("stepIdeaRefined", () => {
  it("klaert eine unklare Kerze mit 1m-Kerzen", () => {
    const cs = candles([[80000, 79500, 81100, 80000]]);
    // 1m: zuerst runter zum Einstieg, dann hoch zum Ziel
    const rows: [number, number, number, number][] = Array.from({ length: 15 }, () => [80000, 79950, 80050, 80000]);
    rows[2] = [80000, 79500, 80000, 79700];
    rows[10] = [80500, 80400, 81100, 81000];
    const fine = candles(rows, START, 60_000);
    const r = stepIdeaRefined(long, waiting(), cs, FAR, fine);
    expect(r.progress.state).toBe("target");
    expect(r.transitions.map((t) => t.to)).toEqual(["open", "target"]);
  });
  it("bleibt unklar ohne vollstaendige 1m-Kerzen", () => {
    const cs = candles([[80000, 79500, 81100, 80000]]);
    expect(stepIdeaRefined(long, waiting(), cs, FAR, []).progress.state).toBe("ambiguous");
  });
});

describe("Alter", () => {
  it("zaehlt ganze Tage", () => {
    expect(ageDays("2026-12-10T06:00:00Z", Date.parse("2026-12-13T05:00:00Z"))).toBe(2);
    expect(ageText(0)).toBe("von heute");
    expect(ageText(1)).toBe("1 Tag alt");
    expect(ageText(5)).toBe("5 Tage alt");
  });
});
