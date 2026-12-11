/**
 * Research only. Does not change V1, V2 weights, grades, or Settings.
 *
 * Frozen before any out-of-sample number is read. The three hypotheses are
 * judged once, on one endpoint:
 *   non-overlapping buys, target 2R, net of 0.5%, week-cluster 98.3% CI
 *   (Bonferroni, 0.05 / 3). A 95% interval is descriptive and is not a pass.
 * H1: close above the prior high, volume at least 1.5x the prior 20 sessions,
 *     KSE-100 regime strong. Stop is the tighter of the 10-session swing
 *     structure and 3 ATR. Skip when that risk is wider than 7.5%.
 * H2: low tags EMA20 and the close holds it, while EMA50 is higher than
 *     five sessions ago. Stop is 2 ATR. Skip when that risk is wider than 7.5%.
 * H3: 20-session close/index in the top quintile, and the sector median
 *     (sectors with at least 5 names) also in the top quintile. Same stop as H1.
 * No threshold below was chosen by looking at 2023-2026.
 *
 *   node --experimental-strip-types scripts/research-round2.ts
 */
import { readFile, writeFile } from "node:fs/promises";
import { actionGapLimit, exDatesFor, quarantineActive } from "../src/lib/adjust.ts";
import { adjustBars } from "../src/lib/adjust.ts";
import type { Bar } from "../src/lib/bars.ts";
import { atr, ema, evaluateSymbol, marketRegimeOf, WEEKLY_SLOPE_ATR, type MarketRegime, type ScanRow } from "../src/lib/scan.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";

const OUT = ".backtest";
const COST = 0.005;
const SESSION = "2026-11-24";
const CIRCUIT = 0.075;
const BOOT = 800;
const BOOT_WEEK = 2000;
const TAIL = 0.05 / 3 / 2;

type Sim = { filled: boolean; r: number | null; exitTime: string; fillTime: string; windowEnd: string };
type Tagged = {
  date: string;
  symbol: string;
  sector: string;
  regime: string;
  sample: "in" | "out";
  sim: Sim;
};

type Plan = {
  date: string;
  week: string;
  symbol: string;
  sector: string;
  sample: "in" | "out";
  regime: string;
  year: string;
  entry: number;
  stop: number;
  risk: number;
  riskPct: number;
  atrPct: number;
  swingPct: number;
  halfAtrPct: number;
  naivePct: number;
  cleanSwingPct: number;
  cleanBothPct: number;
  hole: boolean;
  hole20: boolean;
  quarantine: boolean;
  circuitRisk: boolean;
  rToLevel: number | null;
  tp2R: number | null;
  entryStatus: string;
  blockers: string[];
  actionable: boolean;
  vol: number | null;
  setup: string;
  filled: boolean;
  shardR: number | null;
  appGross: number | null;
  appNet: number | null;
  appNetCons: number | null;
};

function sliceTo(bars: Bar[], session: string): Bar[] {
  let end = bars.length;
  while (end > 0 && bars[end - 1].time > session) end -= 1;
  return end === bars.length ? bars : bars.slice(0, end);
}

function dedup(rows: Tagged[]): Tagged[] {
  const sorted = [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.symbol < b.symbol ? -1 : 1));
  const until = new Map<string, string>();
  const out: Tagged[] = [];
  for (const row of sorted) {
    const busy = until.get(row.symbol);
    if (busy && row.date <= busy) continue;
    out.push(row);
    until.set(row.symbol, row.sim.filled && row.sim.exitTime ? row.sim.exitTime : row.sim.windowEnd);
  }
  return out;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const x = Math.min(sorted.length - 1, Math.max(0, p * (sorted.length - 1)));
  const lo = Math.floor(x);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (x - lo);
}

function mean(xs: number[]): number | null {
  if (xs.length === 0) return null;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

function weekKey(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const utc = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(utc.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((+utc - yearStart) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-${String(week).padStart(2, "0")}`;
}

function clusterMean(values: { key: string; r: number }[], rng: () => number, draws: number, tails: [number, number]): [number | null, number | null, number] {
  const by = new Map<string, number[]>();
  for (const row of values) {
    const list = by.get(row.key) ?? [];
    list.push(row.r);
    by.set(row.key, list);
  }
  const keys = [...by.keys()];
  if (keys.length === 0) return [null, null, 0];
  const means: number[] = [];
  for (let i = 0; i < draws; i += 1) {
    let s = 0;
    let n = 0;
    for (let k = 0; k < keys.length; k += 1) {
      const pick = by.get(keys[Math.floor(rng() * keys.length)]) ?? [];
      for (const r of pick) {
        s += r;
        n += 1;
      }
    }
    if (n) means.push(s / n);
  }
  means.sort((a, b) => a - b);
  return [quantile(means, tails[0]), quantile(means, tails[1]), keys.length];
}

function fmt(n: number | null, d = 2): string {
  return n == null || Number.isNaN(n) ? "—" : n.toFixed(d);
}

function ciText(lo: number | null, hi: number | null): string {
  if (lo == null || hi == null || Number.isNaN(lo) || Number.isNaN(hi)) return "—";
  return `${fmt(lo)} to ${fmt(hi)}`;
}

function table(headers: string[], lines: string[]): string {
  return ["| " + headers.join(" | ") + " |", "|" + headers.map(() => "---").join("|") + "|", ...lines].join("\n");
}

function locked(symbol: string, bars: Bar[], index: number): boolean {
  if (index <= 0) return false;
  if (exDatesFor(symbol).has(bars[index].time)) return false;
  const bar = bars[index];
  const prev = bars[index - 1].close;
  if (!(prev > 0)) return false;
  const move = Math.abs(bar.close - prev) / prev;
  const range = (bar.high - bar.low) / Math.max(bar.close, 1e-9);
  return move >= 0.074 && range < 0.012;
}

function findFill(symbol: string, bars: Bar[], signal: number, entry: number): { index: number; px: number } | null {
  for (let k = 1; k <= 3 && signal + k < bars.length; k += 1) {
    const index = signal + k;
    if (locked(symbol, bars, index)) continue;
    if (bars[index].high >= entry) return { index, px: Math.max(entry, bars[index].open) };
  }
  return null;
}

function play(
  bars: Bar[],
  fill: number,
  fillPx: number,
  stop: number,
  risk: number,
  target: number | null,
  cost: number,
  conservative: boolean,
  ema20: (number | null)[] | null,
  armAt: number | null,
): { r: number; exit: number } | null {
  if (!(risk > 0)) return null;
  const last = Math.min(bars.length - 1, fill + 15);
  if (!conservative && target != null && fillPx >= target) return { r: 0 - (cost * fillPx) / risk, exit: fill };
  let armed = armAt == null;
  let exitPx = bars[last].close;
  let exit = last;
  for (let i = fill; i <= last; i += 1) {
    const bar = bars[i];
    if (!armed && armAt != null && bar.high >= armAt) armed = true;
    const gapStop = bar.open <= stop;
    if (gapStop || bar.low <= stop) {
      exitPx = gapStop ? Math.min(stop, bar.open) : stop;
      exit = i;
      break;
    }
    const allow = target != null && !(conservative && i === fill);
    if (allow && bar.high >= (target as number)) {
      exitPx = target as number;
      exit = i;
      break;
    }
    if (ema20 && armed && i > fill) {
      const line = ema20[i];
      if (line != null && bar.close < line) {
        exitPx = bar.close;
        exit = i;
        break;
      }
    }
  }
  return { r: (exitPx - fillPx) / risk - (cost * fillPx) / risk, exit };
}

function atrCapped(bars: Bar[], period = 14): (number | null)[] {
  const out: (number | null)[] = Array(bars.length).fill(null);
  if (bars.length < period) return out;
  const tr: number[] = [];
  for (let i = 0; i < bars.length; i += 1) {
    if (i === 0) {
      tr.push(bars[i].high - bars[i].low);
      continue;
    }
    const prev = bars[i - 1].close;
    const raw = Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - prev), Math.abs(bars[i].low - prev));
    const cap = prev > 0 ? actionGapLimit(prev) * prev : raw;
    tr.push(Math.min(raw, cap));
  }
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += tr[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < tr.length; i += 1) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

function beyond(prev: number, open: number): boolean {
  if (!(prev > 0) || !(open > 0)) return false;
  return Math.abs(open - prev) / prev > actionGapLimit(prev);
}

type Book = { date: string; r: number };

function lineOf(label: string, rows: Book[], rng: () => number, tails: [number, number] = [0.025, 0.975], draws = BOOT): string {
  const xs = rows.filter((row) => Number.isFinite(row.r));
  const [lo, hi, dates] = clusterMean(xs.map((row) => ({ key: row.date, r: row.r })), rng, draws, tails);
  const wins = xs.filter((row) => row.r > 0).length;
  return `| ${label} | ${xs.length} | ${dates} | ${fmt(xs.length ? (wins / xs.length) * 100 : null, 1)}% | ${fmt(mean(xs.map((row) => row.r)))} | ${ciText(lo, hi)} |`;
}

async function loadSignals(): Promise<Tagged[]> {
  const rows: Tagged[] = [];
  for (const file of ["shard-0.json", "shard-1.json"]) {
    const payload = JSON.parse(await readFile(`${OUT}/${file}`, "utf8")) as Record<string, Tagged[]>;
    rows.push(...(payload[String(WEEKLY_SLOPE_ATR)] ?? payload["0.02"] ?? []));
  }
  return dedup(rows);
}

type Hyp = { date: string; week: string; symbol: string; r: number; sample: "in" | "out" };

function dedupHyp(rows: Hyp[]): Hyp[] {
  const sorted = [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.symbol < b.symbol ? -1 : 1));
  const until = new Map<string, string>();
  const out: Hyp[] = [];
  for (const row of sorted) {
    const busy = until.get(row.symbol);
    if (busy && row.date <= busy) continue;
    out.push(row);
    until.set(row.symbol, row.date);
  }
  return out;
}

async function main() {
  const rng = mulberry32(20261125);
  const t0 = Date.now();
  const cache = JSON.parse(await readFile(`${OUT}/bars-${SESSION}.json`, "utf8")) as {
    bench: Bar[];
    names: { symbol: string; name: string; sector: string; bars: Bar[] }[];
  };
  const bench = sliceTo(cache.bench, SESSION);
  const sections: string[] = [
    "# Round 2, structure and three frozen tests",
    "",
    "V1 stays the default. V2 weights were not changed. Grades were not changed. Settings were not changed.",
    "",
    "This whole path is one bull cycle with two drawdowns (2020 and 2022), not several independent market lives. A positive drift in percent can be that cycle. It is not a second sample.",
    "",
    "Sections 1 to 3 use the published stride-5 de-duplicated long book. Section 4 walks every session. The decision interval in section 4 is a week-cluster 98.3% CI, Bonferroni for three tests. Every other interval is 95% and is not a license to change a weight.",
    "",
  ];

  const rawBy = new Map<string, Bar[]>();
  const adjBy = new Map<string, Bar[]>();
  const sectorOf = new Map<string, string>();
  for (const item of cache.names) {
    if (item.bars.length < 250) continue;
    const raw = sliceTo(item.bars, SESSION);
    if (raw.length < 250) continue;
    rawBy.set(item.symbol, raw);
    adjBy.set(item.symbol, adjustBars(raw, item.symbol));
    sectorOf.set(item.symbol, item.sector || "Unclassified");
  }
  const tagged = (await loadSignals()).filter((row) => adjBy.has(row.symbol));
  const wanted = new Map<string, Tagged[]>();
  for (const row of tagged) {
    const list = wanted.get(row.symbol) ?? [];
    list.push(row);
    wanted.set(row.symbol, list);
  }

  const plans: Plan[] = [];
  let missed = 0;
  let done = 0;
  for (const [symbol, jobs] of wanted) {
    const bars = adjBy.get(symbol);
    if (!bars) continue;
    const atrs = atr(bars, 14);
    const capped = atrCapped(bars);
    const at = new Map(bars.map((bar, index) => [bar.time, index]));
    for (const job of jobs) {
      const signal = at.get(job.date);
      done += 1;
      if (done % 4000 === 0) console.error(`plans ${done}/${tagged.length} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      if (signal == null || signal < 1) {
        missed += 1;
        continue;
      }
      const view = bars.slice(0, signal + 1);
      const evaluated = evaluateSymbol(
        { symbol, name: symbol, sector: job.sector },
        view,
        DEFAULT_SETTINGS,
        job.date,
        [],
        new Set(),
        { marketRegime: job.regime === "strong" || job.regime === "weak" || job.regime === "neutral" ? job.regime : "neutral", lite: true, slopeAtr: WEEKLY_SLOPE_ATR },
      );
      const row: ScanRow | null = evaluated.row;
      if (!row || row.bias !== "LONG" || row.entry == null || row.stop == null || row.risk == null || !(row.risk > 0) || !(row.entry > 0)) {
        missed += 1;
        continue;
      }
      const entry = row.entry;
      const last = signal;
      const atrNow = atrs[last];
      let swing = Infinity;
      let cleanSwing = Infinity;
      let hole = false;
      let hole20 = false;
      const from = Math.max(1, last - 9);
      for (let i = from; i <= last; i += 1) {
        swing = Math.min(swing, bars[i].low);
        const prev = bars[i - 1].close;
        const gap = prev > 0 ? (bars[i].open - prev) / prev : 0;
        const holed = beyond(prev, bars[i].open);
        if (holed) hole = true;
        if (gap < -0.2) hole20 = true;
        const downHole = gap < 0 && holed;
        cleanSwing = Math.min(cleanSwing, downHole ? prev : bars[i].low);
      }
      const atrPct = atrNow != null && atrNow > 0 ? atrNow / entry : NaN;
      const halfAtr = Number.isFinite(atrPct) ? 0.5 * atrPct : NaN;
      const swingPct = Number.isFinite(swing) ? (entry - swing) / entry : NaN;
      const naivePct = Number.isFinite(swingPct) && Number.isFinite(halfAtr) ? swingPct + halfAtr : NaN;
      const cleanAtr = capped[last];
      const cleanSwingPct = Number.isFinite(cleanSwing) && Number.isFinite(halfAtr) ? (entry - cleanSwing) / entry + halfAtr : NaN;
      const cleanBothPct = cleanAtr != null && cleanAtr > 0 && Number.isFinite(cleanSwing) ? (entry - cleanSwing) / entry + (0.5 * cleanAtr) / entry : NaN;
      const tp2R = row.tp2 != null && row.risk > 0 ? Math.abs(row.tp2 - entry) / row.risk : null;
      const blockers = row.blockers ?? [];
      const suspect = quarantineActive(symbol, view);
      const actionable = blockers.length === 0 && row.circuitRisk !== true && row.entryStatus === "actionable" && tp2R != null && tp2R >= 2;
      const fill = findFill(symbol, bars, signal, entry);
      let appGross: number | null = null;
      let appNet: number | null = null;
      let appNetCons: number | null = null;
      if (fill && row.tp1 != null) {
        const gross = play(bars, fill.index, fill.px, row.stop, row.risk, row.tp1, 0, false, null, null);
        const net = play(bars, fill.index, fill.px, row.stop, row.risk, row.tp1, COST, false, null, null);
        const cons = play(bars, fill.index, fill.px, row.stop, row.risk, row.tp1, COST, true, null, null);
        appGross = gross?.r ?? null;
        appNet = net?.r ?? null;
        appNetCons = cons?.r ?? null;
      }
      plans.push({
        date: job.date,
        week: weekKey(job.date),
        symbol,
        sector: job.sector,
        sample: job.sample,
        regime: job.regime,
        year: job.date.slice(0, 4),
        entry,
        stop: row.stop,
        risk: row.risk,
        riskPct: row.risk / entry,
        atrPct,
        swingPct,
        halfAtrPct: halfAtr,
        naivePct,
        cleanSwingPct,
        cleanBothPct,
        hole,
        hole20,
        quarantine: suspect != null,
        circuitRisk: row.circuitRisk === true,
        rToLevel: row.rToLevel,
        tp2R,
        entryStatus: row.entryStatus ?? "—",
        blockers,
        actionable,
        vol: row.volMultiple,
        setup: row.setup,
        filled: fill != null,
        shardR: job.sim.filled ? job.sim.r : null,
        appGross,
        appNet,
        appNetCons,
      });
    }
  }
  console.error(`plans ${plans.length} missed ${missed} ${(Date.now() - t0) / 1000}s`);

  const pctLine = (label: string, rows: Plan[], pick: (row: Plan) => number) => {
    const xs = rows.map((row) => ({ key: row.date, r: pick(row) })).filter((row) => Number.isFinite(row.r));
    const values = xs.map((row) => row.r).sort((a, b) => a - b);
    const boot: number[][] = [[], [], []];
    const by = new Map<string, number[]>();
    for (const row of xs) {
      const list = by.get(row.key) ?? [];
      list.push(row.r);
      by.set(row.key, list);
    }
    const keys = [...by.keys()];
    for (let i = 0; i < BOOT; i += 1) {
      const draw: number[] = [];
      for (let k = 0; k < keys.length; k += 1) {
        const pickDate = by.get(keys[Math.floor(rng() * keys.length)]) ?? [];
        for (const value of pickDate) draw.push(value);
      }
      draw.sort((a, b) => a - b);
      boot[0].push(quantile(draw, 0.1));
      boot[1].push(quantile(draw, 0.5));
      boot[2].push(quantile(draw, 0.9));
    }
    for (const list of boot) list.sort((a, b) => a - b);
    const band = (i: number) => ciText(quantile(boot[i], 0.025) * 100, quantile(boot[i], 0.975) * 100);
    return `| ${label} | ${xs.length} | ${keys.length} | ${fmt(quantile(values, 0.1) * 100)}% | ${fmt(quantile(values, 0.5) * 100)}% | ${fmt(quantile(values, 0.9) * 100)}% | ${band(1, 0.5)} |`;
  };

  sections.push("## 1. How the stop is built", "");
  sections.push("Risk is entry minus the stop, divided by entry. The stop is the 10-session swing low, pulled down to a nearby demand zone when one sits within 2 ATR, then another half ATR under that. `circuitRisk` is this distance above 7.5%. The median below is the app's risk, not a fixed ATR stop.", "");
  sections.push(table(
    ["Slice", "N", "Dates", "p10", "p50", "p90", "p50 95% CI, in percent points"],
    [
      pctLine("All plans", plans, (row) => row.riskPct),
      pctLine("Quarantine off", plans.filter((row) => !row.quarantine), (row) => row.riskPct),
      pctLine("Quarantine on", plans.filter((row) => row.quarantine), (row) => row.riskPct),
      pctLine("10-session window has a hole", plans.filter((row) => row.hole), (row) => row.riskPct),
      pctLine("10-session window clean", plans.filter((row) => !row.hole), (row) => row.riskPct),
      pctLine("Window has a gap over 20%", plans.filter((row) => row.hole20), (row) => row.riskPct),
    ],
  ), "");
  const years = [...new Set(plans.map((row) => row.year))].sort();
  const yearLines: string[] = [];
  for (const year of years) {
    for (const on of [false, true]) {
      yearLines.push(pctLine(`${year} ${on ? "quarantine on" : "quarantine off"}`, plans.filter((row) => row.year === year && row.quarantine === on), (row) => row.riskPct));
    }
  }
  sections.push("Quarantine here is the live rule: an unverified open beyond max(10%, Re 1) plus half a percent, still inside 250 sessions. A 7.5% limit print does not count.", "");
  sections.push(table(["Slice", "N", "Dates", "p10", "p50", "p90", "p50 95% CI, percent points"], yearLines), "");

  const partLine = (label: string, rows: Plan[], pick: (row: Plan) => number) => {
    const xs = rows.map((row) => ({ key: row.date, r: pick(row) })).filter((row) => Number.isFinite(row.r));
    const values = xs.map((row) => row.r).sort((a, b) => a - b);
    const by = new Map<string, number[]>();
    for (const row of xs) {
      const list = by.get(row.key) ?? [];
      list.push(row.r);
      by.set(row.key, list);
    }
    const keys = [...by.keys()];
    const boot: number[] = [];
    for (let i = 0; i < 400; i += 1) {
      const draw: number[] = [];
      for (let k = 0; k < keys.length; k += 1) {
        const pickDate = by.get(keys[Math.floor(rng() * keys.length)]) ?? [];
        for (const value of pickDate) draw.push(value);
      }
      draw.sort((a, b) => a - b);
      boot.push(quantile(draw, 0.5));
    }
    boot.sort((a, b) => a - b);
    return `| ${label} | ${xs.length} | ${keys.length} | ${fmt(quantile(values, 0.5) * 100)}% | ${ciText(quantile(boot, 0.025) * 100, quantile(boot, 0.975) * 100)} | ${fmt(quantile(values, 0.1) * 100)}% | ${fmt(quantile(values, 0.9) * 100)}% |`;
  };
  sections.push("### Where the 17% comes from", "");
  sections.push("Swing percent is entry minus the 10-session low, over entry. Half ATR is the cushion under that low. Naive is those two added, before a demand zone pulls the stop further down. A hole is an open inside that 10-session window wider than the live circuit (max 10% or Re 1, plus half a percent). Clean swing replaces a holed bar's low with the prior close. Clean ATR also caps true range at that same circuit, so a one-day hole cannot inflate ATR.", "");
  sections.push(table(
    ["Piece", "N", "Dates", "p50", "p50 95% CI", "p10", "p90"],
    [
      partLine("App risk", plans, (row) => row.riskPct),
      partLine("Swing low alone", plans, (row) => row.swingPct),
      partLine("Half an ATR", plans, (row) => row.halfAtrPct),
      partLine("Swing plus half ATR, no zone", plans, (row) => row.naivePct),
      partLine("Hole repaired in the swing only", plans, (row) => row.cleanSwingPct),
      partLine("Hole repaired in swing and ATR", plans, (row) => row.cleanBothPct),
      partLine("App risk, window already clean", plans.filter((row) => !row.hole), (row) => row.riskPct),
      partLine("App risk, window has a hole", plans.filter((row) => row.hole), (row) => row.riskPct),
      partLine("App risk, gap over 20% in the window", plans.filter((row) => row.hole20), (row) => row.riskPct),
    ],
  ), "");
  const zoneExtra = plans.map((row) => row.riskPct - row.naivePct).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  sections.push(`Demand-zone widening, app risk minus swing-plus-half-ATR: p50 ${fmt(quantile(zoneExtra, 0.5) * 100)} percentage points (N ${zoneExtra.length}). Positive means the zone pulled the stop down. Negative means the zone did not, and rounding or a swing low above the stop cushion is the difference.`, "");

  const fills = plans.filter((row) => row.filled);
  const count = (label: string, rows: Plan[], pred: (row: Plan) => boolean) => {
    const n = rows.filter(pred).length;
    return `| ${label} | ${rows.length} | ${n} | ${fmt(rows.length ? (n / rows.length) * 100 : null, 1)}% |`;
  };
  sections.push("### What the app already refuses", "");
  sections.push("`circuitRisk` is risk above 7.5%. `rToLevel` is the distance to the first obstacle divided by risk. TP2 under 2R is an app blocker. A null rToLevel means there was no obstacle, so the 1.5R score cap does not fire.", "");
  sections.push(table(
    ["Check", "Base", "Count", "Share"],
    [
      count("Plans with circuitRisk", plans, (row) => row.circuitRisk),
      count("Fills with circuitRisk", fills, (row) => row.circuitRisk),
      count("Plans with rToLevel under 1.5", plans, (row) => row.rToLevel != null && row.rToLevel < 1.5),
      count("Plans with no obstacle", plans, (row) => row.rToLevel == null),
      count("Fills with rToLevel under 1.5", fills, (row) => row.rToLevel != null && row.rToLevel < 1.5),
      count("Plans with TP2 under 2R or missing", plans, (row) => row.tp2R == null || row.tp2R < 2),
      count("Fills with TP2 under 2R or missing", fills, (row) => row.tp2R == null || row.tp2R < 2),
      count("Plans the app calls actionable", plans, (row) => row.actionable),
      count("Fills the app calls actionable", fills, (row) => row.actionable),
    ],
  ), "");
  const blockerCount = new Map<string, number>();
  for (const row of plans) {
    if (row.blockers.length === 0) blockerCount.set("(no blocker)", (blockerCount.get("(no blocker)") ?? 0) + 1);
    for (const item of row.blockers) blockerCount.set(item, (blockerCount.get(item) ?? 0) + 1);
  }
  sections.push(table(
    ["Blocker on the plan", "N", "Share of plans"],
    [...blockerCount.entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => `| ${name} | ${n} | ${fmt((n / plans.length) * 100, 1)}% |`),
  ), "");
  sections.push("Actionable means every blocker is absent, `circuitRisk` is false, TP2 is at least 2R, and entry status is actionable. `Far` is excluded even though the app does not put Far into the blocker list by itself. Late is already a blocker.", "");

  const appLine = (label: string, rows: Plan[], pick: (row: Plan) => number | null) => {
    const xs: Book[] = [];
    for (const row of rows) {
      const r = pick(row);
      if (r == null || !Number.isFinite(r)) continue;
      xs.push({ date: row.date, r });
    }
    return lineOf(label, xs, rng);
  };
  sections.push("### Actionable slice, the app's own TP1", "");
  sections.push("Same buy-stop fill as the published book: next three sessions, fill at max(entry, open), a gap through the stop fills at the open, same-bar stop beats the target. Net is 0.5% of the fill. The conservative row ignores a target on the fill bar. In-sample is a signal through 2022-12-31. This is the current structure, not the capped stop in section 2.", "");
  sections.push(table(
    ["Slice", "Fills", "Dates", "Win", "Mean R", "95% CI"],
    [
      appLine("All fills, TP1 net", fills, (row) => row.appNet),
      appLine("Actionable, TP1 net", fills.filter((row) => row.actionable), (row) => row.appNet),
      appLine("Actionable in-sample, TP1 net", fills.filter((row) => row.actionable && row.sample === "in"), (row) => row.appNet),
      appLine("Actionable out-of-sample, TP1 net", fills.filter((row) => row.actionable && row.sample === "out"), (row) => row.appNet),
      appLine("Actionable, TP1 gross", fills.filter((row) => row.actionable), (row) => row.appGross),
      appLine("Actionable, TP1 net, fill-bar target ignored", fills.filter((row) => row.actionable), (row) => row.appNetCons),
      appLine("Not actionable, TP1 net", fills.filter((row) => !row.actionable), (row) => row.appNet),
    ],
  ), "");
  const actSignals = plans.filter((row) => row.actionable);
  sections.push(`Actionable plans: ${actSignals.length} of ${plans.length}. Of those, filled: ${actSignals.filter((row) => row.filled).length}. In-sample plans ${actSignals.filter((row) => row.sample === "in").length}, out-of-sample plans ${actSignals.filter((row) => row.sample === "out").length}.`, "");

  sections.push("## 2. A tighter stop, and no target inside 1.5R", "");
  sections.push("Same scanner entries. The stop distance is the smaller of the app's structure distance and 3 ATR. If that distance is still wider than 7.5% of entry, the order is skipped. Targets are 1.5R, 2R and 3R on this new, smaller risk, plus a close back under EMA20. The armed trail cannot exit on EMA20 until price has tagged 1.5R. Gross is cost 0. Net is 0.5% of the fill, written in R as cost times fill over the new risk.", "");

  type Var = { name: string; targetR: number | null; trail: boolean; arm: boolean; cost: number; cons: boolean };
  const vars: Var[] = [];
  for (const cost of [0, COST]) {
    for (const cons of [false, true]) {
      for (const targetR of [1.5, 2, 3]) vars.push({ name: `${targetR.toFixed(1)}R ${cost === 0 ? "gross" : "net"}${cons ? " conservative" : ""}`, targetR, trail: false, arm: false, cost, cons });
      vars.push({ name: `EMA20 ${cost === 0 ? "gross" : "net"}${cons ? " conservative" : ""}`, targetR: null, trail: true, arm: false, cost, cons });
      vars.push({ name: `EMA20 armed at 1.5R ${cost === 0 ? "gross" : "net"}${cons ? " conservative" : ""}`, targetR: null, trail: true, arm: true, cost, cons });
    }
  }
  const emaCache = new Map<string, (number | null)[]>();
  const varBooks = new Map<string, { books: Book[]; costRs: number[]; skipped: number; attempted: number }>();
  for (const item of vars) varBooks.set(item.name, { books: [], costRs: [], skipped: 0, attempted: 0 });
  let structAttempt = 0;
  let structSkip = 0;
  for (const [symbol, jobs] of wanted) {
    const bars = adjBy.get(symbol);
    if (!bars) continue;
    if (!emaCache.has(symbol)) emaCache.set(symbol, ema(bars.map((bar) => bar.close), 20));
    const ema20 = emaCache.get(symbol) as (number | null)[];
    const atrs = atr(bars, 14);
    const at = new Map(bars.map((bar, index) => [bar.time, index]));
    const mine = plans.filter((row) => row.symbol === symbol);
    for (const plan of mine) {
      const signal = at.get(plan.date);
      if (signal == null) continue;
      const atrNow = atrs[signal];
      structAttempt += 1;
      if (atrNow == null || !(atrNow > 0)) {
        structSkip += 1;
        continue;
      }
      const structDist = plan.entry - plan.stop;
      const risk = Math.min(structDist, 3 * atrNow);
      if (!(risk > 0) || risk / plan.entry > CIRCUIT) {
        structSkip += 1;
        for (const item of vars) varBooks.get(item.name)!.skipped += 1;
        continue;
      }
      const fill = findFill(symbol, bars, signal, plan.entry);
      for (const item of vars) {
        const box = varBooks.get(item.name)!;
        box.attempted += 1;
        if (!fill) continue;
        const target = item.targetR == null ? null : plan.entry + item.targetR * risk;
        const armAt = item.arm ? plan.entry + 1.5 * risk : null;
        const played = play(bars, fill.index, fill.px, plan.entry - risk, risk, item.trail ? null : target, item.cost, item.cons, item.trail ? ema20 : null, item.trail && item.arm ? armAt : null);
        if (!played) continue;
        box.books.push({ date: plan.date, r: played.r });
        box.costRs.push((COST * fill.px) / risk);
      }
    }
    void jobs;
  }
  sections.push(`Orders: ${structAttempt}. Skipped because the capped risk was still wider than 7.5%, or ATR was missing: ${structSkip}.`, "");
  const varLines: string[] = [];
  for (const item of vars) {
    if (item.cons && item.cost === 0) continue;
    const box = varBooks.get(item.name)!;
    const [lo, hi, dates] = clusterMean(box.books.map((row) => ({ key: row.date, r: row.r })), rng, BOOT, [0.025, 0.975]);
    const wins = box.books.filter((row) => row.r > 0).length;
    const costMean = mean(box.costRs);
    varLines.push(`| ${item.name} | ${box.books.length} | ${dates} | ${fmt(box.books.length ? (wins / box.books.length) * 100 : null, 1)}% | ${fmt(mean(box.books.map((row) => row.r)))} | ${ciText(lo, hi)} | ${fmt(costMean)} |`);
  }
  sections.push(table(["Variant", "Fills", "Dates", "Win", "Mean R", "95% CI", "Mean cost, R"], varLines), "");
  sections.push("Cost in R uses 0.5% of the fill divided by the new risk, including on the gross rows, so the two columns can be compared. A tighter stop makes the same 0.5% a larger R. Conservative means a target on the fill bar does not count. The stop on that bar still does.", "");

  const actBox = varBooks.get("2.0R net");
  sections.push("The 2R net row above is every scanner entry that survived the 7.5% cap. It is not restricted to the actionable slice, and it is not one of the three frozen tests.", "");
  void actBox;

  sections.push("## 3. Same order, signalled names against everyone else", "");
  sections.push("On each scanner signal date, every name that traded gets the same buy-stop: prior high plus one paisa, next three sessions, fill at max(entry, open). The stop is the tighter of the 10-session swing structure and 3 ATR, and the order is skipped when risk is wider than 7.5%. The target is 2R on that risk. A random draw picks, for each scanner signal, one name that traded that day and uses that name's result. The signal is the only thing that differs.", "");

  const indexClose = new Map(bench.map((bar) => [bar.time, bar.close]));
  const benchAt = new Map(bench.map((bar, index) => [bar.time, index]));
  console.error(`mechanical pool ${(Date.now() - t0) / 1000}s`);
  type Mech = { rNet: number | null; rCons: number | null; ret5: number | null; ret10: number | null; ret15: number | null };
  const pool = new Map<string, Map<string, Mech>>();
  const signalDates = [...new Set(plans.map((row) => row.date))].sort();
  const signalSet = new Map<string, Set<string>>();
  for (const row of plans) {
    const set = signalSet.get(row.date) ?? new Set<string>();
    set.add(row.symbol);
    signalSet.set(row.date, set);
  }
  function fwd(bars: Bar[], i: number, sessions: number): number | null {
    const b0 = benchAt.get(bars[i].time);
    if (b0 == null) return null;
    const b1 = b0 + sessions;
    if (b1 >= bench.length || !(bars[i].close > 0)) return null;
    const t1 = bench[b1].time;
    let j = i;
    while (j + 1 < bars.length && bars[j + 1].time <= t1) j += 1;
    if (j === i || !(bars[j].close > 0)) return null;
    return bars[j].close / bars[i].close - 1;
  }
  for (const [symbol, bars] of adjBy) {
    const atrs = atr(bars, 14);
    const at = new Map(bars.map((bar, index) => [bar.time, index]));
    for (const date of signalDates) {
      const i = at.get(date);
      if (i == null || i < 10) continue;
      const atrNow = atrs[i];
      let swing = Infinity;
      for (let k = i - 9; k <= i; k += 1) swing = Math.min(swing, bars[k].low);
      const entry = bars[i - 1].high + 0.01;
      let rNet: number | null = null;
      let rCons: number | null = null;
      if (atrNow != null && atrNow > 0 && entry > 0 && swing < entry) {
        const struct = entry - (swing - 0.5 * atrNow);
        const risk = Math.min(struct, 3 * atrNow);
        if (risk > 0 && risk / entry <= CIRCUIT) {
          const fill = findFill(symbol, bars, i, entry);
          if (fill) {
            const stop = entry - risk;
            const target = entry + 2 * risk;
            const net = play(bars, fill.index, fill.px, stop, risk, target, COST, false, null, null);
            const cons = play(bars, fill.index, fill.px, stop, risk, target, COST, true, null, null);
            rNet = net?.r ?? null;
            rCons = cons?.r ?? null;
          }
        }
      }
      const row: Mech = { rNet, rCons, ret5: fwd(bars, i, 5), ret10: fwd(bars, i, 10), ret15: fwd(bars, i, 15) };
      const day = pool.get(date) ?? new Map<string, Mech>();
      day.set(symbol, row);
      pool.set(date, day);
    }
  }
  console.error(`pool ready ${(Date.now() - t0) / 1000}s`);

  function mechBooks(kind: "signalled" | "other", field: "rNet" | "rCons"): Book[] {
    const out: Book[] = [];
    for (const date of signalDates) {
      const day = pool.get(date);
      const chosen = signalSet.get(date);
      if (!day || !chosen) continue;
      for (const [symbol, row] of day) {
        const isSig = chosen.has(symbol);
        if (kind === "signalled" ? !isSig : isSig) continue;
        const r = row[field];
        if (r == null) continue;
        out.push({ date, r });
      }
    }
    return out;
  }
  function attemptRate(kind: "signalled" | "other"): { attempts: number; fills: number; dates: number } {
    let attempts = 0;
    let got = 0;
    const dates = new Set<string>();
    for (const date of signalDates) {
      const day = pool.get(date);
      const chosen = signalSet.get(date);
      if (!day || !chosen) continue;
      for (const [symbol, row] of day) {
        const isSig = chosen.has(symbol);
        if (kind === "signalled" ? !isSig : isSig) continue;
        attempts += 1;
        dates.add(date);
        if (row.rNet != null) got += 1;
      }
    }
    return { attempts, fills: got, dates: dates.size };
  }
  const sigRate = attemptRate("signalled");
  const othRate = attemptRate("other");
  sections.push(`Signalled attempts ${sigRate.attempts}, fills ${sigRate.fills} (${fmt(sigRate.attempts ? (sigRate.fills / sigRate.attempts) * 100 : null, 1)}%), dates ${sigRate.dates}. Other names attempts ${othRate.attempts}, fills ${othRate.fills} (${fmt(othRate.attempts ? (othRate.fills / othRate.attempts) * 100 : null, 1)}%), dates ${othRate.dates}. An attempt that is skipped for a wide stop, or that never trades through the buy-stop, is not a fill.`, "");
  sections.push(table(
    ["Book", "Fills", "Dates", "Win", "Mean R", "95% CI"],
    [
      lineOf("Signalled, 2R net", mechBooks("signalled", "rNet"), rng),
      lineOf("Other names, 2R net", mechBooks("other", "rNet"), rng),
      lineOf("Signalled, 2R net, fill-bar target ignored", mechBooks("signalled", "rCons"), rng),
      lineOf("Other names, 2R net, fill-bar target ignored", mechBooks("other", "rCons"), rng),
    ],
  ), "");

  const daySymbols = new Map<string, string[]>();
  for (const [date, day] of pool) daySymbols.set(date, [...day.keys()]);
  const drawMeans: number[] = [];
  const drawCons: number[] = [];
  const drawFill: number[] = [];
  for (let draw = 0; draw < 1000; draw += 1) {
    let s = 0;
    let n = 0;
    let c = 0;
    let cn = 0;
    let attempts = 0;
    let fillsN = 0;
    for (const row of plans) {
      const day = pool.get(row.date);
      const symbols = daySymbols.get(row.date);
      if (!day || !symbols || symbols.length === 0) continue;
      const pick = day.get(symbols[Math.floor(rng() * symbols.length)]);
      attempts += 1;
      if (!pick || pick.rNet == null) continue;
      fillsN += 1;
      s += pick.rNet;
      n += 1;
      if (pick.rCons != null) {
        c += pick.rCons;
        cn += 1;
      }
    }
    if (n) drawMeans.push(s / n);
    if (cn) drawCons.push(c / cn);
    if (attempts) drawFill.push(fillsN / attempts);
  }
  drawMeans.sort((a, b) => a - b);
  drawCons.sort((a, b) => a - b);
  drawFill.sort((a, b) => a - b);
  const sigMean = mean(mechBooks("signalled", "rNet").map((row) => row.r));
  const below = sigMean == null ? 0 : drawMeans.filter((value) => value <= sigMean).length;
  sections.push("Random null, 1,000 draws. Each draw has one name per scanner plan, chosen from names that traded that day. The number in the table is the mean R of the draws that filled. The mean of  the plans barely moves, because each draw still has thousands of fills.", "");
  sections.push(table(
    ["Null", "Draws", "p05", "p50", "p95", "Share of draws above 0"],
    [
      `| 2R net | 1000 | ${fmt(quantile(drawMeans, 0.05))} | ${fmt(quantile(drawMeans, 0.5))} | ${fmt(quantile(drawMeans, 0.95))} | ${fmt((drawMeans.filter((v) => v > 0).length / drawMeans.length) * 100, 1)}% |`,
      `| 2R net, fill-bar target ignored | 1000 | ${fmt(quantile(drawCons, 0.05))} | ${fmt(quantile(drawCons, 0.5))} | ${fmt(quantile(drawCons, 0.95))} | ${fmt((drawCons.filter((v) => v > 0).length / drawCons.length) * 100, 1)}% |`,
      `| Fill rate | 1000 | ${fmt(quantile(drawFill, 0.05) * 100, 1)}% | ${fmt(quantile(drawFill, 0.5) * 100, 1)}% | ${fmt(quantile(drawFill, 0.95) * 100, 1)}% | — |`,
    ],
  ), "");
  sections.push(`Signalled 2R net mean is ${fmt(sigMean)}. It sits at the ${fmt(drawMeans.length ? (below / drawMeans.length) * 100 : null, 1)}% percentile of the random fills (share of draws at or below it).`, "");

  sections.push("### Forward return in percent, same dates", "");
  sections.push("Five, ten and fifteen benchmark sessions after the signal date. A stock's return uses its last print on or before that future session. Equal-weight is every name that traded the signal date and has that later print. Excess is the signalled names' average that day minus the universe, and minus the KSE-100. The CI resamples dates.", "");
  const fwdLines: string[] = [];
  for (const h of [5, 10, 15] as const) {
    const field = h === 5 ? "ret5" : h === 10 ? "ret10" : "ret15";
    const sig: Book[] = [];
    const oth: Book[] = [];
    const uni: Book[] = [];
    const excessU: Book[] = [];
    const excessI: Book[] = [];
    let stockN = 0;
    for (const date of signalDates) {
      const day = pool.get(date);
      const chosen = signalSet.get(date);
      const b0 = benchAt.get(date);
      if (!day || !chosen || b0 == null || b0 + h >= bench.length) continue;
      const idx = bench[b0 + h].close / bench[b0].close - 1;
      const all: number[] = [];
      const sigs: number[] = [];
      const others: number[] = [];
      for (const [symbol, row] of day) {
        const ret = row[field];
        if (ret == null) continue;
        all.push(ret);
        if (chosen.has(symbol)) sigs.push(ret);
        else others.push(ret);
      }
      if (sigs.length === 0 || all.length === 0) continue;
      const ms = mean(sigs) as number;
      const mu = mean(all) as number;
      stockN += sigs.length;
      for (const value of sigs) sig.push({ date, r: value });
      for (const value of others) oth.push({ date, r: value });
      uni.push({ date, r: mu });
      excessU.push({ date, r: ms - mu });
      excessI.push({ date, r: ms - idx });
    }
    const pack = (label: string, rows: Book[]) => {
      const [lo, hi, dates] = clusterMean(rows.map((row) => ({ key: row.date, r: row.r })), rng, BOOT, [0.025, 0.975]);
      fwdLines.push(`| ${h} sessions, ${label} | ${label.startsWith("excess") || label === "universe" || label === "index" ? rows.length : rows.length} | ${dates} | ${fmt((mean(rows.map((row) => row.r)) ?? 0) * 100)}% | ${ciText(lo == null ? null : lo * 100, hi == null ? null : hi * 100)} |`);
    };
    pack("signalled names", sig);
    pack("other names", oth);
    pack("universe", uni);
    const idxRows: Book[] = [];
    for (const date of signalDates) {
      const b0 = benchAt.get(date);
      if (b0 == null || b0 + h >= bench.length || !(bench[b0].close > 0)) continue;
      idxRows.push({ date, r: bench[b0 + h].close / bench[b0].close - 1 });
    }
    pack("KSE-100", idxRows);
    pack("excess vs universe", excessU);
    pack("excess vs KSE-100", excessI);
    sections.push(`${h} sessions: signalled stock-dates with a later print ${stockN}.`, "");
    void indexClose;
  }
  sections.push(table(["Horizon", "N", "Dates", "Mean", "95% CI"], fwdLines), "");
  sections.push("N for a name row is stock-dates. N for universe, index, and excess is dates, because those are already one number per day. Means are equal-weight. They are not the trade R.", "");

  sections.push("## 4. Three hypotheses, frozen, then run once", "");
  sections.push("Designed as written above, on the rule and not on a search of 2018-2022. In-sample numbers are a record of what that rule did there. They were not used to pick the target, the stop, or which hypothesis to keep. The out-of-sample pass is the one pass. Decision rows are 2R net. Other targets in the appendix are not extra tests.", "");
  sections.push("Stride is one session. A name does not open a second trade until the first has exited, so overlapping days are not counted as independent. Bootstrap resamples ISO weeks. Independent trades means non-overlapping fills. Dates means distinct signal dates of those fills.", "");

  console.error(`regime ${(Date.now() - t0) / 1000}s`);
  const regimeAt = new Map<string, MarketRegime>();
  for (let i = 250; i < bench.length; i += 1) regimeAt.set(bench[i].time, marketRegimeOf(bench, bench[i].time));
  console.error(`regime done ${(Date.now() - t0) / 1000}s ${regimeAt.size}`);

  const rsByDate = new Map<string, { symbol: string; rs: number; sector: string }[]>();
  const prepared = new Map<string, { bars: Bar[]; atrs: (number | null)[]; ema20: (number | null)[]; ema50: (number | null)[]; at: Map<string, number> }>();
  for (const [symbol, bars] of adjBy) {
    const closes = bars.map((bar) => bar.close);
    const atrs = atr(bars, 14);
    const ema20 = ema(closes, 20);
    const ema50 = ema(closes, 50);
    prepared.set(symbol, { bars, atrs, ema20, ema50, at: new Map(bars.map((bar, index) => [bar.time, index])) });
    const ratios: { i: number; v: number }[] = [];
    for (let i = 0; i < bars.length; i += 1) {
      const ix = indexClose.get(bars[i].time);
      if (ix != null && ix > 0) ratios.push({ i, v: bars[i].close / ix });
    }
    for (let k = 20; k < ratios.length; k += 1) {
      const then = ratios[k - 20].v;
      if (!(then > 0)) continue;
      const rs = ratios[k].v / then - 1;
      const date = bars[ratios[k].i].time;
      const list = rsByDate.get(date) ?? [];
      list.push({ symbol, rs, sector: sectorOf.get(symbol) ?? "Unclassified" });
      rsByDate.set(date, list);
    }
  }
  const h3Names = new Map<string, Set<string>>();
  for (const [date, list] of rsByDate) {
    if (list.length < 20) continue;
    const sorted = [...list].sort((a, b) => a.rs - b.rs);
    const cut = sorted[Math.floor(sorted.length * 0.8)].rs;
    const bySector = new Map<string, number[]>();
    for (const row of list) {
      const bucket = bySector.get(row.sector) ?? [];
      bucket.push(row.rs);
      bySector.set(row.sector, bucket);
    }
    const medians: { sector: string; med: number }[] = [];
    for (const [sector, values] of bySector) {
      if (values.length < 5) continue;
      values.sort((a, b) => a - b);
      const mid = Math.floor(values.length / 2);
      medians.push({ sector, med: values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2 });
    }
    if (medians.length < 5) continue;
    medians.sort((a, b) => a.med - b.med);
    const sectorCut = medians[Math.floor(medians.length * 0.8)].med;
    const hot = new Set(medians.filter((row) => row.med >= sectorCut).map((row) => row.sector));
    const names = new Set<string>();
    for (const row of list) if (row.rs >= cut && hot.has(row.sector)) names.add(row.symbol);
    h3Names.set(date, names);
  }

  type Seed = { date: string; symbol: string; index: number; entry: number; risk: number };
  const seeds: Record<"h1" | "h2" | "h3", Seed[]> = { h1: [], h2: [], h3: [] };
  for (const [symbol, pack] of prepared) {
    const { bars, atrs, ema20, ema50 } = pack;
    for (let i = 250; i < bars.length; i += 1) {
      const atrNow = atrs[i];
      if (atrNow == null || !(atrNow > 0) || !(bars[i - 1].high > 0)) continue;
      const date = bars[i].time;
      const e50 = ema50[i];
      const e50then = ema50[i - 5];
      const e20 = ema20[i];
      if (bars[i].close > bars[i - 1].high && regimeAt.get(date) === "strong") {
        let prior = 0;
        let n = 0;
        for (let k = i - 1; k >= 0 && n < 20; k -= 1) {
          prior += bars[k].volume;
          n += 1;
        }
        const vol = n > 0 && prior > 0 ? bars[i].volume / (prior / n) : 0;
        if (vol >= 1.5) {
          let swing = Infinity;
          for (let k = i - 9; k <= i; k += 1) swing = Math.min(swing, bars[k].low);
          const entry = bars[i - 1].high + 0.01;
          const struct = entry - (swing - 0.5 * atrNow);
          const risk = Math.min(struct, 3 * atrNow);
          if (risk > 0 && risk / entry <= CIRCUIT) seeds.h1.push({ date, symbol, index: i, entry, risk });
        }
      }
      if (e50 != null && e50then != null && e20 != null && e50 > e50then && bars[i].low <= e20 && bars[i].close >= e20) {
        const entry = bars[i].high + 0.01;
        const risk = 2 * atrNow;
        if (entry > 0 && risk > 0 && risk / entry <= CIRCUIT) seeds.h2.push({ date, symbol, index: i, entry, risk });
      }
      if (h3Names.get(date)?.has(symbol)) {
        let swing = Infinity;
        for (let k = i - 9; k <= i; k += 1) swing = Math.min(swing, bars[k].low);
        const entry = bars[i - 1].high + 0.01;
        const struct = entry - (swing - 0.5 * atrNow);
        const risk = Math.min(struct, 3 * atrNow);
        if (risk > 0 && entry > 0 && risk / entry <= CIRCUIT) seeds.h3.push({ date, symbol, index: i, entry, risk });
      }
    }
  }
  console.error(`seeds h1 ${seeds.h1.length} h2 ${seeds.h2.length} h3 ${seeds.h3.length}`);

  function settle(list: Seed[], targetR: number | "ema"): Hyp[] {
    const sorted = [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.symbol < b.symbol ? -1 : 1));
    const until = new Map<string, string>();
    const out: Hyp[] = [];
    for (const seed of sorted) {
      const busy = until.get(seed.symbol);
      if (busy && seed.date <= busy) continue;
      const bars = adjBy.get(seed.symbol);
      if (!bars) continue;
      const fill = findFill(seed.symbol, bars, seed.index, seed.entry);
      const windowEnd = bars[Math.min(bars.length - 1, seed.index + 3)].time;
      if (!fill) {
        until.set(seed.symbol, windowEnd);
        continue;
      }
      const stop = seed.entry - seed.risk;
      const ema20 = targetR === "ema" ? prepared.get(seed.symbol)?.ema20 ?? null : null;
      const target = targetR === "ema" ? null : seed.entry + targetR * seed.risk;
      const played = play(bars, fill.index, fill.px, stop, seed.risk, target, COST, false, ema20, null);
      if (!played) {
        until.set(seed.symbol, windowEnd);
        continue;
      }
      until.set(seed.symbol, bars[played.exit].time);
      out.push({ date: seed.date, week: weekKey(seed.date), symbol: seed.symbol, r: played.r, sample: seed.date <= "2022-12-31" ? "in" : "out" });
    }
    return out;
  }

  const decision = (["h1", "h2", "h3"] as const).map((id) => ({ id, trades: settle(seeds[id], 2) }));
  const tails: [number, number] = [TAIL, 1 - TAIL];
  const hypLine = (label: string, rows: Hyp[]) => {
    const [lo, hi, weeks] = clusterMean(rows.map((row) => ({ key: row.week, r: row.r })), rng, BOOT_WEEK, tails);
    const dates = new Set(rows.map((row) => row.date)).size;
    const wins = rows.filter((row) => row.r > 0).length;
    return `| ${label} | ${rows.length} | ${dates} | ${weeks} | ${fmt(rows.length ? (wins / rows.length) * 100 : null, 1)}% | ${fmt(mean(rows.map((row) => row.r)))} | ${ciText(lo, hi)} |`;
  };
  sections.push("Signals before the one-position rule, stride 1:", "");
  sections.push(table(
    ["Hypothesis", "Raw signals"],
    [
      `| H1 breakout, volume, strong regime | ${seeds.h1.length} |`,
      `| H2 EMA20 pullback, EMA50 rising | ${seeds.h2.length} |`,
      `| H3 top quintile and top sectors | ${seeds.h3.length} |`,
    ],
  ), "");
  sections.push("### Decision, 2R net, 98.3% week-cluster CI", "");
  sections.push(table(
    ["Test", "Independent fills", "Dates", "Weeks", "Win", "Mean R", "98.3% CI"],
    decision.flatMap((item) => [
      hypLine(`${item.id} in-sample, record only`, item.trades.filter((row) => row.sample === "in")),
      hypLine(`${item.id} out-of-sample, the one pass`, item.trades.filter((row) => row.sample === "out")),
    ]),
  ), "");
  sections.push("A pass would need the out-of-sample 98.3% interval entirely above zero and at least 300 independent fills. Weeks are the bootstrap clusters. Dates are not independent of each other inside a week.", "");

  sections.push("### Appendix, not part of the three tests", "");
  sections.push("Same frozen entries. Shown so a different target is not a hidden second look. These intervals are 95% and were not pre-registered.", "");
  const appendix: string[] = [];
  for (const id of ["h1", "h2", "h3"] as const) {
    for (const target of [1.5, 3, "ema"] as const) {
      const trades = settle(seeds[id], target === "ema" ? "ema" : target).filter((row) => row.sample === "out");
      const [lo, hi, weeks] = clusterMean(trades.map((row) => ({ key: row.week, r: row.r })), rng, BOOT, [0.025, 0.975]);
      const dates = new Set(trades.map((row) => row.date)).size;
      appendix.push(`| ${id} ${target === "ema" ? "EMA20" : `${target}R`} OOS | ${trades.length} | ${dates} | ${weeks} | ${fmt(mean(trades.map((row) => row.r)))} | ${ciText(lo, hi)} |`);
    }
  }
  sections.push(table(["Appendix", "Independent fills", "Dates", "Weeks", "Mean R", "95% CI"], appendix), "");
  sections.push("No weight, default, or grade was changed. The bar for a change is the out-of-sample 98.3% interval above zero and 300 independent fills on a pre-registered test. Descriptive 95% intervals do not clear that bar.", "");

  await writeFile(`${OUT}/research-round2.md`, sections.join("\n"));
  console.error(`wrote ${(Date.now() - t0) / 1000}s`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
