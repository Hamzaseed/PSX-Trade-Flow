/**
 * Walk-forward swing backtest on the raw PSX daily feed, adjusted only by
 * verified rows in corporate-actions.json. Raw cache files are read, not rewritten.
 *
 *   node --experimental-strip-types scripts/backtest.ts
 *   SLOPES=0,0.01,0.02,0.05 node --experimental-strip-types scripts/backtest.ts
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { adjustBars, exDatesFor, flagCorporateGaps, type GapFlag } from "../src/lib/adjust.ts";
import type { Bar } from "../src/lib/bars.ts";
import { ema, evaluateSymbol, annotateRanks, marketRegimeOf, gradeOf, WEEKLY_SLOPE_ATR, type ScanRow } from "../src/lib/scan.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";

const OUT = ".backtest";
const COST = Number(process.env.COST ?? "0.005");
const STRIDE = Number(process.env.STRIDE ?? "5");
const MIN_BARS = 250;
const SESSION = "2026-11-24";
const MAX_OPEN = Number(process.env.MAX_OPEN ?? "5");
const BOOT = Number(process.env.BOOT ?? "1000");

type Meta = { symbol: string; name: string; sector: string };

type ExitKind = "stop" | "target" | "time" | "";

type Sim = {
  filled: boolean;
  r: number | null;
  hold: number | null;
  win: boolean | null;
  exitKind: ExitKind;
  exitTime: string;
  fillTime: string;
  windowEnd: string;
};

type Plan = {
  entry: number | null;
  stop: number | null;
  risk: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
};

type Parts = { context: number; regime: number; volume: number; adx: number; setup: number; rs: number };

type Tagged = {
  date: string;
  symbol: string;
  sector: string;
  grade: string;
  gradeV2: string;
  setup: string;
  regime: string;
  score: number;
  sample: "in" | "out";
  parts: Parts;
  sim: Sim;
};

function locked(symbol: string, bars: Bar[], index: number): boolean {
  if (index <= 0) return false;
  if (exDatesFor(symbol).has(bars[index].time)) return false;
  const bar = bars[index];
  const prev = bars[index - 1].close;
  if (!(prev > 0)) return false;
  const move = Math.abs(bar.close - prev) / prev;
  const range = (bar.high - bar.low) / bar.close;
  return move >= 0.074 && range < 0.012;
}

function simulateLong(symbol: string, bars: Bar[], signal: number, row: Plan, cost: number): Sim {
  const windowEnd = bars[Math.min(bars.length - 1, signal + 3)].time;
  const empty: Sim = { filled: false, r: null, hold: null, win: null, exitKind: "", exitTime: "", fillTime: "", windowEnd };
  if (row.entry == null || row.stop == null || row.risk == null || !(row.risk > 0)) return empty;
  let fill = -1;
  let fillPx = row.entry;
  for (let k = 1; k <= 3 && signal + k < bars.length; k += 1) {
    const index = signal + k;
    if (locked(symbol, bars, index)) continue;
    if (bars[index].high >= row.entry) {
      fill = index;
      fillPx = Math.max(row.entry, bars[index].open);
      break;
    }
  }
  if (fill < 0) return empty;
  const risk = row.risk;
  const planned = [row.tp1, row.tp2, row.tp3].filter((n): n is number => n != null && n > (row.entry as number));
  if (planned.some((tp) => fillPx >= tp)) {
    const r = 0 - (cost * fillPx) / risk;
    return { filled: true, r, hold: 0, win: r > 0, exitKind: "target", exitTime: bars[fill].time, fillTime: bars[fill].time, windowEnd };
  }
  const targets = planned.filter((tp) => tp > fillPx);
  let exit = fillPx;
  let hold = 0;
  let exitKind: ExitKind = "time";
  const last = Math.min(bars.length - 1, fill + 15);
  for (let i = fill; i <= last; i += 1) {
    const bar = bars[i];
    const gapStop = bar.open <= row.stop;
    const stopHit = gapStop || bar.low <= row.stop;
    const targetHit = targets.some((tp) => bar.high >= tp);
    if (stopHit) {
      exit = gapStop ? Math.min(row.stop, bar.open) : row.stop;
      hold = i - fill;
      exitKind = "stop";
      break;
    }
    if (targetHit) {
      exit = targets.find((tp) => bar.high >= tp) ?? targets[0];
      hold = i - fill;
      exitKind = "target";
      break;
    }
    if (i === last) {
      exit = bar.close;
      hold = i - fill;
      exitKind = "time";
    }
  }
  const r = (exit - fillPx) / risk - (cost * fillPx) / risk;
  return { filled: true, r, hold, win: r > 0, exitKind, exitTime: bars[fill + hold].time, fillTime: bars[fill].time, windowEnd };
}

function sliceTo(bars: Bar[], session: string): Bar[] {
  let end = bars.length;
  while (end > 0 && bars[end - 1].time > session) end -= 1;
  return bars.slice(0, end);
}

function sampleOf(date: string): "in" | "out" {
  return date <= "2022-12-31" ? "in" : "out";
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

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function maxDrawdownR(rs: number[]): number {
  let equity = 0;
  let peak = 0;
  let dd = 0;
  for (const r of rs) {
    equity += r;
    peak = Math.max(peak, equity);
    dd = Math.min(dd, equity - peak);
  }
  return dd;
}

type Stat = {
  label: string;
  n: number;
  fills: number;
  fillRate: number;
  winRate: number;
  avgWin: number | null;
  avgLoss: number | null;
  expectancy: number;
  stop: number;
  target: number;
  time: number;
  medianHold: number | null;
  maxDdR: number;
  ciLo: number | null;
  ciHi: number | null;
};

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

function bootstrapMean(rows: Tagged[], rng: () => number): [number | null, number | null] {
  const byDate = new Map<string, number[]>();
  for (const row of rows) {
    if (!row.sim.filled || row.sim.r == null) continue;
    const list = byDate.get(row.date) ?? [];
    list.push(row.sim.r);
    byDate.set(row.date, list);
  }
  const dates = [...byDate.keys()];
  if (dates.length === 0) return [null, null];
  const means: number[] = [];
  for (let i = 0; i < BOOT; i += 1) {
    let sum = 0;
    let n = 0;
    for (let k = 0; k < dates.length; k += 1) {
      const pick = byDate.get(dates[Math.floor(rng() * dates.length)]) ?? [];
      for (const r of pick) {
        sum += r;
        n += 1;
      }
    }
    if (n > 0) means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  if (means.length === 0) return [null, null];
  const lo = means[Math.floor(0.025 * (means.length - 1))];
  const hi = means[Math.ceil(0.975 * (means.length - 1))];
  return [lo, hi];
}

function summarize(rows: Tagged[], label: string, rng: () => number): Stat {
  const filled = rows.filter((row) => row.sim.filled && row.sim.r != null);
  const rs = filled.map((row) => row.sim.r as number);
  const wins = rs.filter((r) => r > 0);
  const losses = rs.filter((r) => r <= 0);
  const [ciLo, ciHi] = bootstrapMean(rows, rng);
  return {
    label,
    n: rows.length,
    fills: filled.length,
    fillRate: rows.length ? filled.length / rows.length : 0,
    winRate: rs.length ? wins.length / rs.length : 0,
    avgWin: wins.length ? wins.reduce((s, n) => s + n, 0) / wins.length : null,
    avgLoss: losses.length ? losses.reduce((s, n) => s + n, 0) / losses.length : null,
    expectancy: rs.length ? rs.reduce((s, n) => s + n, 0) / rs.length : 0,
    stop: filled.filter((row) => row.sim.exitKind === "stop").length,
    target: filled.filter((row) => row.sim.exitKind === "target").length,
    time: filled.filter((row) => row.sim.exitKind === "time").length,
    medianHold: median(filled.map((row) => row.sim.hold ?? 0)),
    maxDdR: maxDrawdownR(rs),
    ciLo,
    ciHi,
  };
}

function group(rows: Tagged[], key: (row: Tagged) => string, rng: () => number) {
  const map = new Map<string, Tagged[]>();
  for (const row of rows) {
    const name = key(row);
    const list = map.get(name) ?? [];
    list.push(row);
    map.set(name, list);
  }
  return [...map.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([label, list]) => summarize(list, label, rng));
}

function line(stat: Stat) {
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  const num = (n: number | null, d = 2) => (n == null ? "—" : n.toFixed(d));
  const exits = stat.fills ? `${stat.stop}/${stat.target}/${stat.time}` : "—";
  const ci = stat.ciLo == null || stat.ciHi == null ? "—" : `${num(stat.ciLo)} to ${num(stat.ciHi)}`;
  return `| ${stat.label} | ${stat.n} | ${stat.fills} | ${pct(stat.fillRate)} | ${pct(stat.winRate)} | ${num(stat.avgWin)} | ${num(stat.avgLoss)} | ${num(stat.expectancy)} | ${ci} | ${exits} | ${num(stat.medianHold)} | ${num(stat.maxDdR)} |`;
}

const HEADER =
  "| Slice | Signals | Fills | Fill | Win | Avg win | Avg loss | Expectancy | 95% CI | Exits S/T/Time | Median hold | Sum-R DD |";
const RULE = "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|";

function table(title: string, stats: Stat[]) {
  return [`## ${title}`, "", HEADER, RULE, ...stats.map(line)].join("\n");
}

type Book = { taken: number; skipped: number; endEquity: number; maxDdPct: number; pathDdR: number };

function portfolio(rows: Tagged[], maxOpen: number): Book {
  const filled = rows.filter((row) => row.sim.filled && row.sim.r != null && row.sim.exitTime && row.sim.fillTime);
  const days = [...new Set(filled.flatMap((row) => [row.sim.fillTime, row.sim.exitTime]))].sort();
  let equity = 1;
  let peak = 1;
  let maxDd = 0;
  const open: { symbol: string; exit: string; r: number; budget: number }[] = [];
  let taken = 0;
  let skipped = 0;
  const byFill = new Map<string, Tagged[]>();
  for (const row of filled) {
    const list = byFill.get(row.sim.fillTime) ?? [];
    list.push(row);
    byFill.set(row.sim.fillTime, list);
  }
  for (const day of days) {
    for (const pos of open) {
      if (pos.exit <= day) equity += pos.budget * pos.r;
    }
    const still = open.filter((pos) => pos.exit > day);
    open.length = 0;
    open.push(...still);
    peak = Math.max(peak, equity);
    maxDd = Math.min(maxDd, equity / peak - 1);
    const todays = (byFill.get(day) ?? []).sort((a, b) => (a.symbol < b.symbol ? -1 : 1));
    for (const row of todays) {
      if (open.length >= maxOpen || open.some((pos) => pos.symbol === row.symbol)) {
        skipped += 1;
        continue;
      }
      open.push({ symbol: row.symbol, exit: row.sim.exitTime, r: row.sim.r as number, budget: equity * 0.01 });
      taken += 1;
    }
  }
  for (const pos of open) equity += pos.budget * pos.r;
  peak = Math.max(peak, equity);
  maxDd = Math.min(maxDd, equity / peak - 1);
  return { taken, skipped, endEquity: equity, maxDdPct: maxDd, pathDdR: maxDrawdownR(filled.map((row) => row.sim.r as number)) };
}

function regrade(row: Tagged, drop: keyof Parts | null): string {
  const parts = row.parts;
  const keys: (keyof Parts)[] = ["context", "regime", "volume", "adx", "setup", "rs"];
  let score = 0;
  for (const key of keys) if (key !== drop) score += parts[key];
  return gradeOf(Math.max(0, Math.min(100, score)));
}

function continuity(symbol: string, raw: Bar[], exDate: string) {
  const adjusted = adjustBars(raw, symbol);
  const i = adjusted.findIndex((bar) => bar.time >= exDate);
  if (i <= 0) return `${symbol} ${exDate}: ex print not in the sample`;
  const gap = (adjusted[i].open - adjusted[i - 1].close) / adjusted[i - 1].close;
  const closes = adjusted.map((bar) => bar.close);
  const series = ema(closes, 200);
  const prev = series[i - 1];
  const now = series[i];
  const jump = prev != null && now != null && prev !== 0 ? (now - prev) / prev : null;
  const rawGap = (raw[i].open - raw[i - 1].close) / raw[i - 1].close;
  return `${symbol} ${adjusted[i].time}: raw open gap ${(rawGap * 100).toFixed(2)}%, adjusted open gap ${(gap * 100).toFixed(2)}%, EMA200 step ${jump == null ? "—" : `${(jump * 100).toFixed(2)}%`}. Prior adjusted close ${adjusted[i - 1].close.toFixed(2)}, ex open ${adjusted[i].open.toFixed(2)}.`;
}

async function loadCache(): Promise<{ bench: Bar[]; names: (Meta & { bars: Bar[] })[] }> {
  const raw = await readFile(`${OUT}/bars-${SESSION}.json`, "utf8");
  return JSON.parse(raw) as { bench: Bar[]; names: (Meta & { bars: Bar[] })[] };
}

function walk(
  bench: Bar[],
  series: Map<string, { meta: Meta; bars: Bar[] }>,
  dates: string[],
  slopeAtr: number,
): Tagged[] {
  const tagged: Tagged[] = [];
  let n = 0;
  for (const date of dates) {
    n += 1;
    if (n % 40 === 0) console.error(`slope ${slopeAtr} date ${n}/${dates.length} ${date}`);
    const benchSlice = sliceTo(bench, date);
    const regime = marketRegimeOf(benchSlice, date, slopeAtr);
    const batch: ScanRow[] = [];
    const at = new Map<string, { bars: Bar[]; index: number }>();
    for (const pack of series.values()) {
      const bars = sliceTo(pack.bars, date);
      if (bars.length < MIN_BARS) continue;
      if (bars[bars.length - 1].time !== date) continue;
      const evaluated = evaluateSymbol(pack.meta, bars, DEFAULT_SETTINGS, date, benchSlice, new Set(), {
        marketRegime: regime,
        slopeAtr,
        lite: true,
      });
      if (!evaluated.row || evaluated.row.bias !== "LONG") continue;
      batch.push(evaluated.row);
      at.set(pack.meta.symbol, { bars: pack.bars, index: bars.length - 1 });
    }
    annotateRanks(batch);
    for (const row of batch) {
      const pack = at.get(row.symbol);
      if (!pack) continue;
      const parts = row.v2Parts ?? { context: 0, regime: 0, volume: 0, adx: 0, setup: 0, rs: 0 };
      tagged.push({
        date,
        symbol: row.symbol,
        sector: row.sector,
        grade: row.grade,
        gradeV2: row.gradeV2 ?? "—",
        setup: row.setup,
        regime: row.marketRegime ?? regime,
        score: row.score,
        sample: sampleOf(date),
        parts,
        sim: simulateLong(row.symbol, pack.bars, pack.index, row, COST),
      });
    }
  }
  return tagged;
}

function rHistogram(rows: Tagged[]) {
  const filled = rows.filter((row) => row.sim.filled && row.sim.r != null);
  const rs = filled.map((row) => row.sim.r as number).sort((a, b) => a - b);
  if (rs.length === 0) return "No fills.";
  const at = (p: number) => rs[Math.min(rs.length - 1, Math.floor(p * (rs.length - 1)))];
  const exits = {
    stop: filled.filter((row) => row.sim.exitKind === "stop").length,
    target: filled.filter((row) => row.sim.exitKind === "target").length,
    time: filled.filter((row) => row.sim.exitKind === "time").length,
  };
  return [
    `Fills ${rs.length}. Min ${rs[0].toFixed(2)}R, p10 ${at(0.1).toFixed(2)}R, median ${at(0.5).toFixed(2)}R, p90 ${at(0.9).toFixed(2)}R, max ${rs[rs.length - 1].toFixed(2)}R.`,
    `Exits: stop ${exits.stop}, target ${exits.target}, time-stop ${exits.time}.`,
    `Sum-of-R drawdown ${maxDrawdownR(rs).toFixed(2)}R. That path adds every fill in date order. It is not a 1% equity book, so a small cluster of losses can print a fraction of one R even when there are dozens of trades.`,
  ].join(" ");
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const cache = await loadCache();
  const bench = adjustBars(cache.bench, "KSE100");
  const series = new Map<string, { meta: Meta; bars: Bar[] }>();
  const flags: GapFlag[] = [];
  for (const item of cache.names) {
    if (item.bars.length < MIN_BARS) continue;
    flags.push(...flagCorporateGaps(item.symbol, item.bars));
    series.set(item.symbol, { meta: { symbol: item.symbol, name: item.name, sector: item.sector }, bars: adjustBars(item.bars, item.symbol) });
  }
  const slopes = (process.env.SLOPES ?? String(WEEKLY_SLOPE_ATR)).split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
  const shards = Math.max(1, Number(process.env.SHARDS ?? "1"));
  const shard = process.env.SHARD == null ? null : Number(process.env.SHARD);
  const allDates = bench.map((bar) => bar.time).filter((_, index) => index >= MIN_BARS && index % STRIDE === 0);
  const dates = shard == null ? allDates : allDates.filter((_, index) => index % shards === shard);
  console.error(`walk ${dates.length}/${allDates.length} dates × ${series.size} symbols · slopes ${slopes.join(",")}`);
  const rawBySlope = new Map<number, Tagged[]>();
  const rng = mulberry32(20261124);
  const slopeLines: string[] = [];
  let primary: Tagged[] = [];
  if (process.env.MERGE === "1") {
    for (let s = 0; s < shards; s += 1) {
      const payload = JSON.parse(await readFile(`${OUT}/shard-${s}.json`, "utf8")) as Record<string, Tagged[]>;
      for (const [key, rows] of Object.entries(payload)) {
        const slope = Number(key);
        const list = rawBySlope.get(slope) ?? [];
        list.push(...rows);
        rawBySlope.set(slope, list);
      }
    }
    for (const slope of [...rawBySlope.keys()].sort((a, b) => a - b)) {
      const book = dedup(rawBySlope.get(slope) ?? []);
      slopeLines.push(line(summarize(book, String(slope), rng)));
      if (Math.abs(slope - WEEKLY_SLOPE_ATR) < 1e-9) primary = book;
      console.error(`merged slope ${slope} deduped ${book.length}`);
    }
  } else {
    for (const slope of slopes) {
      const tagged = walk(bench, series, dates, slope);
      rawBySlope.set(slope, tagged);
      if (shard != null) {
        console.error(`shard ${shard} slope ${slope} signals ${tagged.length}`);
        continue;
      }
      const book = dedup(tagged);
      const stat = summarize(book, String(slope), rng);
      slopeLines.push(line(stat));
      if (Math.abs(slope - WEEKLY_SLOPE_ATR) < 1e-9) primary = book;
      console.error(`slope ${slope} signals ${tagged.length} deduped ${book.length} fills ${stat.fills} exp ${stat.expectancy.toFixed(3)}`);
    }
    if (shard != null) {
      const payload: Record<string, Tagged[]> = {};
      for (const [slope, rows] of rawBySlope) payload[String(slope)] = rows;
      await writeFile(`${OUT}/shard-${shard}.json`, JSON.stringify(payload));
      console.error(`wrote shard ${shard} slopes ${slopes.join(",")}`);
      return;
    }
  }
  if (primary.length === 0 && slopes.length && process.env.MERGE !== "1") {
    primary = dedup(walk(bench, series, dates, slopes[0]));
  }

  const rawCountNote = primary;
  const v1ab = primary.filter((row) => row.grade === "A" || row.grade === "B");
  const v2a = primary.filter((row) => row.gradeV2 === "A");
  const bookV1 = portfolio(v1ab, MAX_OPEN);
  const bookAll = portfolio(primary, MAX_OPEN);

  const symbols = [...series.keys()];
  const randomPlans: Tagged[] = [];
  const targetN = v1ab.length || 1;
  let guard = 0;
  while (randomPlans.length < targetN && guard < targetN * 20) {
    guard += 1;
    const symbol = symbols[Math.floor(rng() * symbols.length)];
    const date = dates[Math.floor(rng() * dates.length)];
    const pack = series.get(symbol);
    if (!pack) continue;
    const bars = sliceTo(pack.bars, date);
    const last = bars[bars.length - 1];
    if (!last || last.time !== date) continue;
    const entry = last.close;
    const plan: Plan = { entry, stop: entry * 0.95, risk: entry * 0.05, tp1: entry * 1.05, tp2: entry * 1.1, tp3: entry * 1.15 };
    randomPlans.push({
      date,
      symbol,
      sector: pack.meta.sector,
      grade: "R",
      gradeV2: "R",
      setup: "random",
      regime: "random",
      score: 0,
      sample: sampleOf(date),
      parts: { context: 0, regime: 0, volume: 0, adx: 0, setup: 0, rs: 0 },
      sim: simulateLong(symbol, pack.bars, bars.length - 1, plan, COST),
    });
  }
  const randomDedup = dedup(randomPlans);

  const drops: (keyof Parts)[] = ["context", "regime", "volume", "adx", "setup", "rs"];
  const ablation: Stat[] = [summarize(primary.filter((row) => regrade(row, null) === "A"), "V2 A full", rng)];
  for (const drop of drops) {
    ablation.push(summarize(primary.filter((row) => regrade(row, drop) === "A"), `V2 A without ${drop}`, rng));
  }

  const unverified = flags.filter((flag) => !flag.verified);
  const watched = ["SYS", "LUCK", "MEBL", "HUBC", "UBL", "MARI"];
  const bySymbol = new Map(cache.names.map((item) => [item.symbol, item.bars]));
  const notes = [
    continuity("SYS", bySymbol.get("SYS") ?? [], "2025-06-02"),
    continuity("LUCK", bySymbol.get("LUCK") ?? [], "2025-04-28"),
    continuity("MEBL", bySymbol.get("MEBL") ?? [], "2021-09-09"),
    continuity("UBL", bySymbol.get("UBL") ?? [], "2025-06-23"),
    continuity("MARI", bySymbol.get("MARI") ?? [], "2024-09-16"),
  ];

  const md = [
    "# Swing backtest on adjusted prices",
    "",
    `Session cap ${SESSION}. Symbols with ${MIN_BARS}+ raw bars: ${series.size}. Stride ${STRIDE}. Round-trip cost ${(COST * 100).toFixed(2)}%.`,
    "",
    "The /historical route accepts start and end only. There is no adjusted switch. Prices used here are the raw feed, then divided before each verified ex-date in corporate-actions.json. Volume is multiplied by the same ratio. The cache file is still the raw feed.",
    "",
    "V1 is the grade in the tables unless the row says V2. V2 weights were not changed. Weekly slope fraction 0.02 is the production constant. It was taken from the distribution of weekly histogram moves (near the 25th percentile of |move| / weekly ATR, whose median is about 0.036). It was not picked from this backtest.",
    "",
    "Fill: a buy-stop fills at max(entry, that bar's open) when one of the next 3 sessions trades the entry. A stop that gaps through fills at min(stop, open). Same-bar stop and target counts as a stop. Time stop after 15 sessions. Circuit-lock bars are skipped, and so is a verified split session.",
    "",
    "One symbol keeps a single setup until that trade exits, or until the 3-day fill window ends if it never fills. The tables below are that de-duplicated set.",
    "",
    "In-sample is a signal date through 2022-12-31. Out-of-sample is 2023-01-01 onward.",
    "",
    "Biases: today's All Share list (survivorship), current KMI membership is not applied, circuit locks use a 7.4% move with a tight range, and only verified share-count actions are adjusted. Unverified gaps stay in the price.",
    "",
    "## Continuity after the verified adjustments",
    "",
    ...notes.map((note) => `- ${note}`),
    "",
    "SYS 2022-03-31 (raw factor about 1.89 versus a 2-for-1) is not applied. The February 2022 company letter is a 30% bonus whose book closure was 21–22 March, and the price did not gap then. Alpha Spread labels 31 March a 2-for-1, but the open was 380 against a theoretical 358.86, outside the 1% clean-ratio band. HUBC 2022-10-11 is the Rs 15.50 cash dividend (book-closure notice shows no bonus). Cash is not removed.",
    "",
    table("De-duplicated, all dates", [summarize(primary, "All longs", rng)]),
    "",
    table("In-sample 2018-2022", [summarize(primary.filter((row) => row.sample === "in"), "In-sample", rng)]),
    "",
    table("Out-of-sample 2023-2026", [summarize(primary.filter((row) => row.sample === "out"), "Out-of-sample", rng)]),
    "",
    table("V1 grade", group(primary, (row) => `V1 ${row.grade}`, rng)),
    "",
    table("V2 grade", group(primary.filter((row) => row.gradeV2 !== "—"), (row) => `V2 ${row.gradeV2}`, rng)),
    "",
    table("Setup", group(primary, (row) => row.setup, rng)),
    "",
    table("Regime", group(primary, (row) => row.regime, rng)),
    "",
    table("Sector", group(primary, (row) => row.sector, rng)),
    "",
    table("V1 grade, in-sample", group(primary.filter((row) => row.sample === "in"), (row) => `V1 ${row.grade}`, rng)),
    "",
    table("V1 grade, out-of-sample", group(primary.filter((row) => row.sample === "out"), (row) => `V1 ${row.grade}`, rng)),
    "",
    table("V2 grade, in-sample", group(primary.filter((row) => row.sample === "in"), (row) => `V2 ${row.gradeV2}`, rng)),
    "",
    table("V2 grade, out-of-sample", group(primary.filter((row) => row.sample === "out"), (row) => `V2 ${row.gradeV2}`, rng)),
    "",
    "## Portfolio equity",
    "",
    `Each accepted fill risks 1% of equity at the fill. At most ${MAX_OPEN} positions are open. A new fill is skipped when the book is full.`,
    "",
    `V1 A/B de-duplicated fills considered: taken ${bookV1.taken}, skipped ${bookV1.skipped}, end equity ${bookV1.endEquity.toFixed(3)} (start 1), max equity drawdown ${(bookV1.maxDdPct * 100).toFixed(2)}%. Sum-of-R path on those fills ${bookV1.pathDdR.toFixed(2)}R.`,
    "",
    `All de-duplicated longs: taken ${bookAll.taken}, skipped ${bookAll.skipped}, end equity ${bookAll.endEquity.toFixed(3)}, max equity drawdown ${(bookAll.maxDdPct * 100).toFixed(2)}%.`,
    "",
    "## Random baseline",
    "",
    `Same count of attempts as de-duplicated V1 A/B signals (${v1ab.length}). Entry is that day's close, stop 5% under it, targets 1R 2R 3R, same 3-day buy-stop, same gap fill, same 15-session time stop, same cost. Seed 20261124.`,
    "",
    table("Baseline", [summarize(randomDedup, "Random same rules", rng), summarize(v1ab, "V1 A/B", rng)]),
    "",
    "## V2 ablation",
    "",
    "Each row rebuilds the V2 grade with that component's points removed, then keeps grade A. The trade result itself is not resimulated. This does not change the live weights.",
    "",
    table("Ablation of grade A", ablation),
    "",
    "## Slope threshold",
    "",
    "0.02 stays the production threshold. These rows are the de-duplicated long book at each fraction of weekly ATR. The threshold was not chosen by looking at this table.",
    "",
    HEADER,
    RULE,
    ...slopeLines,
    "",
    "## V2 grade A, R distribution",
    "",
    rHistogram(v2a),
    "",
    "## Why the old V1 A/B line said both 8 and 4",
    "",
    "On the previous 20-name unadjusted run (trades-after.csv) there were 8 V1 A/B signals and 4 fills. The mean of those 4 fills is +0.613R. Weighting the published grade averages by the 8 signals instead of the 4 fills gives (1×0.106 + 7×0.783) / 8 = +0.698R. The two headlines are the same sample counted two ways: 8 signals versus 4 fills. The 4 unfilled B signals (LUCK 2021-06-03, MLCF 2023-07-17, MEBL 2024-06-06, PPL 2026-02-04) have no R.",
    "",
    `Signals in this adjusted run, before de-duplication, are not in the tables. De-duplicated rows: ${rawCountNote.length}.`,
    "",
    `Gaps wider than 12% that match a clean ratio: ${flags.length}. Unverified, so not applied: ${unverified.length}.`,
    "",
    "Watched names still unverified:" ,
    "",
    unverified.filter((flag) => watched.includes(flag.symbol)).map((flag) => `- ${flag.symbol} ${flag.time} gap ${flag.gapPct}% factor ${flag.factor} near ${flag.matchedRatio}`).join("\n") || "- None.",
    "",
  ].join("\n");

  const csv = [
    "date,symbol,sector,grade,gradeV2,setup,regime,sample,filled,r,hold,exit",
    ...primary.map((row) =>
      [row.date, row.symbol, row.sector.replaceAll(",", " "), row.grade, row.gradeV2, row.setup, row.regime, row.sample, row.sim.filled, row.sim.r ?? "", row.sim.hold ?? "", row.sim.exitKind].join(","),
    ),
  ].join("\n");
  await writeFile(`${OUT}/summary-adjusted.md`, md);
  await writeFile(`${OUT}/trades-adjusted.csv`, csv);
  await writeFile(
    `${OUT}/gap-flags.csv`,
    ["symbol,date,gapPct,factor,matchedRatio,verified", ...flags.map((flag) => [flag.symbol, flag.time, flag.gapPct, flag.factor, flag.matchedRatio, flag.verified].join(","))].join("\n"),
  );
  console.log(md);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
