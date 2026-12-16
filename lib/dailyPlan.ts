// Tagesplan (Toby 28.10.2026): fester Morgen-Ablauf in fuenf Schritten,
// Ergebnis ist ein Wenn-Dann-Plan mit Alarmen. Gespeichert pro Tag in
// daily_plans (jsonb), geschrieben ueber /api/daily-plan.
//
// Zonen hier sind Bereiche mit Rolle und Notiz (Docht bis Koerper). Die
// eigenen Zonen aus own_zones (nur Preise) lassen sich uebernehmen.
// D13 gehoert seit 27.10.2026 nicht mehr zum Regelwerk und fehlt deshalb.

export type ZoneRole = "sell" | "buy";
export type Trend = "up" | "down" | "range";
export type FundingState = "base" | "high" | "neg";
export type OiMove = "up" | "flat" | "down";
export type Driver = "spot" | "perp" | "none";
export type Direction = "long" | "short";

export interface PlanZone {
  role: ZoneRole;
  lo: string;
  hi: string;
  note: string;
}

export type InvalidTf = "1h" | "4h" | "1d";
export const INVALID_TF_OPTIONS: InvalidTf[] = ["1h", "4h", "1d"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function newIdeaId(): string {
  return crypto.randomUUID();
}

export interface Scenario {
  /**
   * Feste Kennung der Idee (Toby 13.12.2026, Ideen ohne Zeitverfall). Die Idee
   * lebt in plan_ideas ueber den Tag hinaus; die Kennung verbindet beide.
   */
  id?: string;
  dir: Direction;
  /** "Meine Idee" frei formuliert (Toby 04.12.2026, Ideen-Karte). */
  idea?: string;
  /** Index in zones, als String ("" = keine gewaehlt). */
  zone: string;
  confirm: string;
  entry: string;
  stop: string;
  target: string;
  /** Freie Notiz zur Ungueltigkeit (prueft Nexus nicht). */
  invalid: string;
  /**
   * Ungueltig-Marke (optional): Schliesst eine Kerze im Zeitrahmen invalidTf
   * jenseits davon (Long: darunter, Short: darueber), bevor der Einstieg kam,
   * endet die Idee als "ungueltig" (mit Push).
   */
  invalidAt?: string;
  invalidTf?: InvalidTf;
  /**
   * Wann Richtung, Einstieg, Stop oder Ziel zuletzt geaendert wurden (ISO).
   * Setzt nur der Server beim Speichern (lib/planOutcome.ts stampScenarios);
   * ab hier wertet Nexus das Szenario an den Kursen aus.
   */
  setAt?: string;
}

export interface DailyPlanData {
  /** Tagesgedanke, frei (Toby 04.12.2026), z. B. "CPI um 14:30, vorher nichts". */
  thought: string;
  /**
   * Chart-Fotos des Tages (Toby 06.12.2026: 1-3 pro Tag), Pfade im privaten
   * Storage-Bucket plan-photos ("YYYY-MM-DD/<uuid>.jpg"). Hochladen, anzeigen
   * und loeschen nur ueber /api/daily-plan/photo.
   */
  photos: string[];
  events: "ja" | "nein" | null;
  block: string;
  price: string;
  trend: Trend | null;
  zones: PlanZone[];
  poc: string;
  funding: FundingState | null;
  crowd: string;
  gap: string;
  oi: OiMove | null;
  driver: Driver | null;
  scens: Scenario[];
  notrade: string;
  happened: "A" | "B" | "C" | "D" | "keins" | null;
  kept: "ja" | "nein" | null;
  review: string;
}

export const MIN_CRV = 1.5;
// 11.12.2026 (Toby: "weshalb kann ich nicht alle meine Zonen auswaehlen?"):
// Zum Start nimmt der Plan die PLAN_START_ZONES naechsten Zonen um den Kurs;
// weitere lassen sich bis MAX_ZONES aus AutarkTrade dazunehmen.
export const MAX_ZONES = 10;
export const PLAN_START_ZONES = 6;
export const MAX_SCENARIOS = 4;
export const MAX_PHOTOS = 3;
/** Gueltiger Foto-Pfad im Bucket; alles andere verwirft normalizePlan. */
export const PHOTO_PATH_RE = /^\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/;
/** Minuten je Schritt: Termine, Tageschart, Zonen, Perp-Lage, Plan. */
export const STEP_MINUTES = [2, 5, 5, 3, 5] as const;
export const STEP_NAMES = ["Termine", "Tageschart", "Zonen", "Perp-Lage", "Plan schreiben"] as const;
/** Breite einer aus own_zones uebernommenen Zone: +-0,2 % um den Preis. */
export const OWN_ZONE_HALF_WIDTH = 0.002;

export const SCENARIO_LETTERS = "ABCD";

export function defaultConfirm(dir: Direction): string {
  return dir === "long"
    ? "1H schliesst über der Zone, 15m-Bestätigung, Verkäufe aufgefangen"
    : "1H schliesst unter der Zone, 15m-Bestätigung, Käufe aufgefangen";
}

export function newScenario(dir: Direction): Scenario {
  return {
    id: newIdeaId(),
    dir,
    idea: "",
    zone: "",
    confirm: defaultConfirm(dir),
    entry: "",
    stop: "",
    target: "",
    invalid: "",
    invalidAt: "",
    invalidTf: "4h",
  };
}

/** Ungueltig-Marke als Text, z. B. "4H-Schluss über 81'300" (leer ohne Marke). */
export function invalidText(sc: Scenario): string {
  const at = num(sc.invalidAt);
  if (at === null) return "";
  return `${(sc.invalidTf ?? "4h").toUpperCase()}-Schluss ${sc.dir === "long" ? "unter" : "über"} ${fmt(at)}`;
}

/** Neuer Tag: Zonen vom Vortag uebernehmen (morgens nur pruefen, nicht neu zeichnen). */
export function emptyPlan(previousZones: PlanZone[] = []): DailyPlanData {
  return {
    thought: "",
    photos: [],
    events: null,
    block: "",
    price: "",
    trend: null,
    zones: previousZones.length
      ? previousZones.map((z) => ({ ...z }))
      : [
          { role: "sell", lo: "", hi: "", note: "" },
          { role: "buy", lo: "", hi: "", note: "" },
        ],
    poc: "",
    funding: null,
    crowd: "",
    gap: "",
    oi: null,
    driver: null,
    scens: [newScenario("long"), newScenario("short")],
    notrade: "",
    happened: null,
    kept: null,
    review: "",
  };
}

export function num(v: string | null | undefined): number | null {
  const n = parseFloat(String(v ?? "").replace(/'/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

export const fmt = (n: number | null, d = 0) =>
  n === null || !Number.isFinite(n) ? "—" : n.toLocaleString("de-CH", { minimumFractionDigits: d, maximumFractionDigits: d });

export interface ResolvedZone {
  index: number;
  role: ZoneRole;
  lo: number;
  hi: number;
  note: string;
}

export function resolvedZones(plan: DailyPlanData): ResolvedZone[] {
  return plan.zones
    .map((z, index) => ({ index, role: z.role, a: num(z.lo), b: num(z.hi), note: z.note }))
    .filter((z): z is typeof z & { a: number; b: number } => z.a !== null && z.b !== null)
    .map((z) => ({ index: z.index, role: z.role, lo: Math.min(z.a, z.b), hi: Math.max(z.a, z.b), note: z.note }))
    .sort((x, y) => y.hi - x.hi);
}

/**
 * Level = Zone ohne Breite (in AutarkTrade eine Horizontale oder ein
 * horizontaler Strahl, Toby 16.12.2026: "ich brauche auch die Levels zur
 * Auswahl"). Kommt ueber autark-sync mit von = bis.
 */
export function isLevel(z: { lo: number | string | null; hi: number | string | null }): boolean {
  const a = typeof z.lo === "number" ? z.lo : num(z.lo);
  const b = typeof z.hi === "number" ? z.hi : num(z.hi);
  return a !== null && b !== null && Math.round(a) === Math.round(b);
}

/** "R 81'000–81'300 (Name)" fuer Zonen, "R Level 79'600 (Name)" fuer Levels. */
export function zoneText(role: ZoneRole, lo: number | null, hi: number | null, note: string): string {
  const where = isLevel({ lo, hi }) ? `Level ${fmt(lo)}` : `${fmt(lo)}–${fmt(hi)}`;
  return `${role === "sell" ? "R" : "S"} ${where}${note ? ` (${note})` : ""}`;
}

export function zoneLabel(z: ResolvedZone): string {
  return zoneText(z.role, z.lo, z.hi, z.note);
}

export function nearestPlanZones(plan: DailyPlanData): {
  above: ResolvedZone | null;
  below: ResolvedZone | null;
  inside: ResolvedZone | null;
} {
  const p = num(plan.price);
  const zs = resolvedZones(plan);
  if (p === null) return { above: null, below: null, inside: null };
  return {
    above: zs.filter((z) => z.lo > p).sort((a, b) => a.lo - b.lo)[0] ?? null,
    below: zs.filter((z) => z.hi < p).sort((a, b) => b.hi - a.hi)[0] ?? null,
    inside: zs.find((z) => z.lo <= p && p <= z.hi) ?? null,
  };
}

export interface OwnZoneInput {
  price: number;
  lo: number | null;
  hi: number | null;
  label: string | null;
  source: string | null;
}

/**
 * Eigene Zonen (own_zones) als Plan-Zonen. Aus AutarkTrade kommen Bereich und
 * Name mit; manuelle Zonen haben nur einen Preis und werden +-0,2 % breit.
 * Rolle nach Lage zum Kurs (Rollentausch): ueber dem Kurs Verkaeufer, darunter Kaeufer.
 */
export function zonesFromOwn(zones: OwnZoneInput[], price: number | null): PlanZone[] {
  return [...zones]
    .sort((a, b) => b.price - a.price)
    .map((z) => {
      const lo = z.lo ?? z.price * (1 - OWN_ZONE_HALF_WIDTH);
      const hi = z.hi ?? z.price * (1 + OWN_ZONE_HALF_WIDTH);
      return {
        role: price !== null && (lo + hi) / 2 < price ? "buy" : "sell",
        lo: String(Math.round(lo)),
        hi: String(Math.round(hi)),
        note: z.label || (z.source === "autark" ? "aus AutarkTrade" : "eigene Zone"),
      };
    });
}

/** Schluessel einer Zone fuer Vergleiche (gerundeter Bereich). */
export function planZoneKey(z: { lo: string; hi: string }): string {
  const a = num(z.lo);
  const b = num(z.hi);
  return a === null || b === null ? "" : `${Math.round(Math.min(a, b))}-${Math.round(Math.max(a, b))}`;
}

/**
 * Die n Zonen am naechsten zum Kurs, wenn moeglich je zur Haelfte darueber und
 * darunter (fehlt eine Seite, fuellt die andere auf), von oben nach unten.
 * Ohne Kurs die ersten n wie zonesFromOwn. Vorher (bis 11.12.2026) waren es die
 * n hoechsten, bei fallendem Kurs fehlten so gerade die Zonen am Kurs.
 */
export function startZonesFromOwn(zones: OwnZoneInput[], price: number | null, n = PLAN_START_ZONES): PlanZone[] {
  const all = zonesFromOwn(zones, price);
  if (price === null) return all.slice(0, n);
  const mid = (z: PlanZone) => ((num(z.lo) ?? 0) + (num(z.hi) ?? 0)) / 2;
  const above = all.filter((z) => mid(z) >= price).sort((a, b) => mid(a) - mid(b));
  const below = all.filter((z) => mid(z) < price).sort((a, b) => mid(b) - mid(a));
  const half = Math.ceil(n / 2);
  let takeAbove = Math.min(above.length, half);
  const takeBelow = Math.min(below.length, n - takeAbove);
  takeAbove = Math.min(above.length, n - takeBelow);
  return [...above.slice(0, takeAbove), ...below.slice(0, takeBelow)].sort((a, b) => mid(b) - mid(a));
}

const TREND_TEXT: Record<Trend, string> = {
  up: "Aufwärts (höhere Hochs und Tiefs)",
  down: "Abwärts (tiefere Hochs und Tiefs)",
  range: "Seitwärts (Range)",
};

export function trendText(plan: DailyPlanData): string {
  return plan.trend ? TREND_TEXT[plan.trend] : "—";
}

export interface PerpVerdict {
  text: string;
  reasons: string[];
}

/** Rueckenwind aus Funding, Positionierung, OI und Treiber (Schwellen wie lib/positioning, lib/fundingLevels). */
export function perpVerdict(plan: DailyPlanData): PerpVerdict {
  const reasons: string[] = [];
  let longCrowded = 0;
  let shortCrowded = 0;
  if (plan.funding === "high") {
    longCrowded++;
    reasons.push("Funding über 0,01 %: Longs zahlen mehr");
  }
  if (plan.funding === "neg") {
    shortCrowded++;
    reasons.push("Funding negativ: Shorts zahlen");
  }
  const crowd = num(plan.crowd);
  const gap = num(plan.gap);
  if (crowd !== null && crowd >= 65) {
    longCrowded++;
    reasons.push(`Masse ${fmt(crowd)} % long: viele kleine Longs`);
  }
  if (crowd !== null && crowd < 50) {
    shortCrowded++;
    reasons.push(`Masse nur ${fmt(crowd)} % long: Short-lastig`);
  }
  if (gap !== null && gap <= 0) {
    longCrowded++;
    reasons.push("Top-Trader nicht longer als die Masse");
  }
  if (plan.driver === "perp" && plan.oi === "up") reasons.push("Bewegung von Hebel getragen, OI steigt: fragil");
  if (plan.driver === "spot") reasons.push("Bewegung von Spot getragen: belastbarer");
  let text = "Kein Rückenwind für eine Seite";
  if (shortCrowded > longCrowded) text = "Rückenwind für Long (Short-Seite überfüllt)";
  if (longCrowded > shortCrowded) text = "Vorsicht bei Long (Long-Seite überfüllt)";
  return { text, reasons };
}

export interface ScenarioCheck {
  ready: boolean;
  risk: number | null;
  reward: number | null;
  crv: number | null;
  onPlan: boolean;
  zone: ResolvedZone | null;
  problems: { text: string; blocking: boolean }[];
}

export function checkScenario(plan: DailyPlanData, sc: Scenario): ScenarioCheck {
  const zs = resolvedZones(plan);
  const zone = zs.find((z) => String(z.index) === sc.zone) ?? null;
  const e = num(sc.entry);
  const s = num(sc.stop);
  const t = num(sc.target);
  if (e === null || s === null || t === null) {
    return { ready: false, risk: null, reward: null, crv: null, onPlan: false, zone, problems: [] };
  }
  const dir = sc.dir === "long" ? 1 : -1;
  const risk = (e - s) * dir;
  const reward = (t - e) * dir;
  const crv = risk > 0 ? reward / risk : null;
  const problems: ScenarioCheck["problems"] = [];
  if (risk <= 0) problems.push({ text: `Stop liegt auf der falschen Seite (muss ${sc.dir === "long" ? "unter" : "über"} dem Einstieg sein).`, blocking: true });
  if (reward <= 0) problems.push({ text: `Ziel liegt auf der falschen Seite (muss ${sc.dir === "long" ? "über" : "unter"} dem Einstieg sein).`, blocking: true });
  if (zone) {
    const against = (sc.dir === "long" && zone.role === "sell") || (sc.dir === "short" && zone.role === "buy");
    if (against && !/ausbruch|körper|retest/i.test(sc.confirm)) {
      problems.push({
        text: `${sc.dir === "long" ? "Long an einem R" : "Short an einem S"}: nur als Ausbruch mit 4H-Körper und Retest.`,
        blocking: false,
      });
    }
    if (sc.dir === "long" && s >= zone.lo) problems.push({ text: "Stop liegt nicht unter der Zone.", blocking: false });
    if (sc.dir === "short" && s <= zone.hi) problems.push({ text: "Stop liegt nicht über der Zone.", blocking: false });
  }
  if (plan.trend === "down" && sc.dir === "long") problems.push({ text: "Long gegen den Tages-Abwärtstrend.", blocking: false });
  if (plan.trend === "up" && sc.dir === "short") problems.push({ text: "Short gegen den Tages-Aufwärtstrend.", blocking: false });
  const blocker = zs.find((z) =>
    sc.dir === "long" ? z.role === "sell" && z.lo > e && z.lo < t : z.role === "buy" && z.hi < e && z.hi > t
  );
  if (blocker) problems.push({ text: `Zwischen Einstieg und Ziel liegt ${zoneLabel(blocker)}. Ziel davor setzen.`, blocking: false });
  const onPlan = crv !== null && crv >= MIN_CRV && risk > 0 && reward > 0;
  return { ready: true, risk, reward, crv, onPlan, zone, problems };
}

export function alarmPrices(plan: DailyPlanData): number[] {
  const out = new Set<number>();
  const { above, below } = nearestPlanZones(plan);
  if (above) out.add(above.lo);
  if (below) out.add(below.hi);
  for (const sc of plan.scens) {
    const c = checkScenario(plan, sc);
    if (c.onPlan && c.zone) out.add(sc.dir === "long" ? c.zone.hi : c.zone.lo);
  }
  return [...out].sort((a, b) => b - a);
}

export function noTradeSuggestion(plan: DailyPlanData): string {
  const { above, below, inside } = nearestPlanZones(plan);
  if (inside) return `Preis steht in der Zone ${fmt(inside.lo)}–${fmt(inside.hi)}: nur mit Bestätigung handeln`;
  if (above && below) return `zwischen ${fmt(below.hi)} und ${fmt(above.lo)}`;
  return "";
}

export function planText(dateIso: string, plan: DailyPlanData): string {
  const lines: string[] = [];
  lines.push(`TAGESPLAN ${dateIso.split("-").reverse().join(".")}`, "");
  if (plan.thought) lines.push(`Gedanke:    ${plan.thought}`);
  lines.push(`Termine:    ${plan.events === "ja" ? `Sperrzeit ${plan.block || "(eintragen)"}` : plan.events === "nein" ? "keine" : "—"}`);
  lines.push(`Tageschart: ${trendText(plan)}`);
  lines.push(`Perp-Lage:  ${perpVerdict(plan).text}`);
  lines.push(`Preis:      ${fmt(num(plan.price))}`, "");
  lines.push("ZONEN");
  for (const z of resolvedZones(plan)) lines.push(`  ${z.role === "sell" ? "▼" : "▲"} ${zoneLabel(z)}`);
  lines.push("");
  plan.scens.forEach((sc, i) => {
    const c = checkScenario(plan, sc);
    const tag = !c.ready ? "unvollständig" : c.onPlan ? `CRV ${fmt(c.crv, 1)}` : `CRV ${fmt(c.crv, 1)} → NICHT HANDELN`;
    lines.push(`${SCENARIO_LETTERS[i]} ${sc.dir === "long" ? "LONG" : "SHORT"} [${tag}]`);
    if (sc.idea) lines.push(`  IDEE ${sc.idea}`);
    if (c.zone) lines.push(`  WENN Preis an ${zoneLabel(c.zone)}`);
    lines.push(`  UND  ${sc.confirm || "(Bestätigung)"}`);
    lines.push(`  DANN Einstieg ${fmt(num(sc.entry))}  Stop ${fmt(num(sc.stop))}  Ziel ${fmt(num(sc.target))}`);
    if (invalidText(sc)) lines.push(`  UNGÜLTIG wenn ${invalidText(sc)} (vor dem Einstieg)`);
    if (sc.invalid) lines.push(`  NOTIZ ${sc.invalid}`);
    lines.push("");
  });
  lines.push(`KEIN TRADE: ${plan.notrade || noTradeSuggestion(plan) || "(eintragen)"}`);
  const al = alarmPrices(plan);
  lines.push(`ALARME:     ${al.length ? al.map((a) => fmt(a)).join(" / ") : "(Zonen eintragen)"}`);
  if (plan.happened || plan.kept || plan.review) {
    lines.push("", `ABENDS: eingetreten ${plan.happened ?? "—"}, Plan eingehalten ${plan.kept ?? "—"}`);
    if (plan.review) lines.push(`  ${plan.review}`);
  }
  return lines.join("\n");
}

/** Welcher Schritt laut 20-Minuten-Ablauf gerade dran ist (null = fertig). */
export function currentStep(elapsedMinutes: number): { index: number; leftMinutes: number } | null {
  let end = 0;
  for (let i = 0; i < STEP_MINUTES.length; i++) {
    end += STEP_MINUTES[i];
    if (elapsedMinutes < end) return { index: i, leftMinutes: end - elapsedMinutes };
  }
  return null;
}

/** Defensive Uebernahme gespeicherter Daten (aeltere Plaene, fehlende Felder). */
export function normalizePlan(raw: unknown): DailyPlanData {
  const base = emptyPlan();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<DailyPlanData>;
  return {
    ...base,
    ...r,
    thought: typeof r.thought === "string" ? r.thought : "",
    photos: Array.isArray(r.photos)
      ? r.photos.filter((p): p is string => typeof p === "string" && PHOTO_PATH_RE.test(p)).slice(0, MAX_PHOTOS)
      : [],
    zones: Array.isArray(r.zones) ? r.zones.slice(0, MAX_ZONES) : base.zones,
    scens: Array.isArray(r.scens) ? r.scens.slice(0, MAX_SCENARIOS).map(normalizeScenario) : base.scens,
  };
}

/** Kennung und Ungueltig-Marke ergaenzen (aeltere Plaene haben beides nicht). */
function normalizeScenario(raw: Scenario): Scenario {
  const sc = { ...raw };
  if (typeof sc.id !== "string" || !UUID_RE.test(sc.id)) sc.id = newIdeaId();
  if (typeof sc.invalidAt !== "string") sc.invalidAt = "";
  if (!INVALID_TF_OPTIONS.includes(sc.invalidTf as InvalidTf)) sc.invalidTf = "4h";
  if (typeof sc.invalid !== "string") sc.invalid = "";
  return sc;
}

/** Toleranz, mit der ein Alarm-Preis einer Szenario-Zone zugeordnet wird (0,3 %). */
export const ALARM_ZONE_TOLERANCE = 0.003;

/**
 * Welche Szenarien betrifft ein ausgeloester Alarm? Nur Szenarien auf dem
 * Plan (CRV ok), deren Zone den Preis enthaelt oder hoechstens 0,3 % entfernt ist.
 */
export function scenariosForAlarm(plan: DailyPlanData, price: number | null): string[] {
  if (price === null) return [];
  const out: string[] = [];
  plan.scens.forEach((sc, i) => {
    const c = checkScenario(plan, sc);
    if (!c.onPlan || !c.zone) return;
    const lo = c.zone.lo * (1 - ALARM_ZONE_TOLERANCE);
    const hi = c.zone.hi * (1 + ALARM_ZONE_TOLERANCE);
    if (price >= lo && price <= hi) out.push(SCENARIO_LETTERS[i]);
  });
  return out;
}
