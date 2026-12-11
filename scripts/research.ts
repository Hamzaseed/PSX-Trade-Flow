/**
 * Research only. Does not change V1, V2 weights, or Settings.
 *   node --experimental-strip-types scripts/research.ts
 *   REPLAY=0 skips the entry/exit path pass.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { suspectGaps, exDatesFor, flagCorporateGaps, actionGapLimit, QUARANTINE_SESSIONS, type SuspectGap } from "../src/lib/adjust.ts";
import { adjustBars } from "../src/lib/adjust.ts";
import type { Bar } from "../src/lib/bars.ts";
import { atr, ema, evaluateSymbol, sumParts, WEEKLY_SLOPE_ATR, type ScanRow } from "../src/lib/scan.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";

const OUT = ".backtest";
const COST = 0.005;
const SESSION = "2026-11-24";
const REPLAY = process.env.REPLAY !== "0";
const CASH = [{ symbol: "HUBC", exDate: "2022-10-11", cash: 15.5, note: "Rs 15.50 final dividend. Raw low 63.53 equals prior close 79.03 minus 15.50." }];

type Sim = { filled: boolean; r: number | null; hold: number | null; exitKind: string; exitTime: string; fillTime: string; windowEnd: string };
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

type Plan = { entry: number; stop: number; risk: number; tp1: number | null; tp2: number | null; tp3: number | null };

function sliceTo(bars: Bar[], session: string): Bar[] {
  let end = bars.length;
  while (end > 0 && bars[end - 1].time > session) end -= 1;
  return bars.slice(0, end);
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
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))));
  return sorted[i];
}

function mean(xs: number[]): number | null {
  if (xs.length === 0) return null;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

function clusterCi(values: { date: string; r: number }[], rng: () => number, draws = 800): [number | null, number | null, number] {
  const by = new Map<string, number[]>();
  for (const row of values) {
    const list = by.get(row.date) ?? [];
    list.push(row.r);
    by.set(row.date, list);
  }
  const dates = [...by.keys()];
  if (dates.length === 0) return [null, null, 0];
  const means: number[] = [];
  for (let i = 0; i < draws; i += 1) {
    let s = 0;
    let n = 0;
    for (let k = 0; k < dates.length; k += 1) {
      const pick = by.get(dates[Math.floor(rng() * dates.length)]) ?? [];
      for (const r of pick) {
        s += r;
        n += 1;
      }
    }
    if (n) means.push(s / n);
  }
  means.sort((a, b) => a - b);
  return [quantile(means, 0.025), quantile(means, 0.975), dates.length];
}

function fmt(n: number | null, d = 2): string {
  return n == null || Number.isNaN(n) ? "—" : n.toFixed(d);
}

function ciText(lo: number | null, hi: number | null): string {
  if (lo == null || hi == null) return "—";
  return `${fmt(lo)} to ${fmt(hi)}`;
}

function rank(xs: number[]): number[] {
  const order = xs.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const out = Array<number>(xs.length);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1].v === order[i].v) j += 1;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) out[order[k].i] = avg;
    i = j + 1;
  }
  return out;
}

function pearson(x: number[], y: number[]): number | null {
  const n = x.length;
  if (n < 3) return null;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i += 1) {
    sx += x[i];
    sy += y[i];
  }
  const mx = sx / n;
  const my = sy / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i += 1) {
    const a = x[i] - mx;
    const b = y[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  if (dx === 0 || dy === 0) return null;
  return num / Math.sqrt(dx * dy);
}

function spearman(x: number[], y: number[]): number | null {
  return pearson(rank(x), rank(y));
}

function spearmanCi(rows: { date: string; x: number; y: number }[], rng: () => number): { rho: number | null; lo: number | null; hi: number | null; n: number; dates: number } {
  const rho = spearman(rows.map((r) => r.x), rows.map((r) => r.y));
  const by = new Map<string, { x: number; y: number }[]>();
  for (const row of rows) {
    const list = by.get(row.date) ?? [];
    list.push(row);
    by.set(row.date, list);
  }
  const dates = [...by.keys()];
  const draws: number[] = [];
  for (let i = 0; i < 400; i += 1) {
    const xs: number[] = [];
    const ys: number[] = [];
    for (let k = 0; k < dates.length; k += 1) {
      const pick = by.get(dates[Math.floor(rng() * dates.length)]) ?? [];
      for (const item of pick) {
        xs.push(item.x);
        ys.push(item.y);
      }
    }
    const value = spearman(xs, ys);
    if (value != null) draws.push(value);
  }
  draws.sort((a, b) => a - b);
  return { rho, lo: draws.length ? quantile(draws, 0.025) : null, hi: draws.length ? quantile(draws, 0.975) : null, n: rows.length, dates: dates.length };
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

type ExitName = "tp1" | "tp2" | "tp3" | "r15" | "r2" | "r3" | "chandelier" | "ema20" | "time10" | "tp1-conservative";

function runExit(
  symbol: string,
  bars: Bar[],
  fill: number,
  fillPx: number,
  stop: number,
  risk: number,
  target: number | null,
  name: ExitName,
  cost: number,
  atrNow: number | null,
  ema20: (number | null)[],
): number | null {
  if (!(risk > 0)) return null;
  const conservative = name === "tp1-conservative";
  const timeOnly = name === "time10";
  const last = Math.min(bars.length - 1, fill + (timeOnly ? 10 : 15));
  if (!timeOnly && !conservative && target != null && fillPx >= target) return 0 - (cost * fillPx) / risk;
  let trailHigh = bars[fill].high;
  let exit = bars[last].close;
  for (let i = fill; i <= last; i += 1) {
    const bar = bars[i];
    trailHigh = Math.max(trailHigh, bar.high);
    const gapStop = bar.open <= stop;
    const hardStop = gapStop || bar.low <= stop;
    let trailStop = false;
    let trailPx = stop;
    if (name === "chandelier" && atrNow != null && atrNow > 0) {
      trailPx = trailHigh - 3 * atrNow;
      trailStop = bar.low <= trailPx;
    }
    if (hardStop || trailStop) {
      exit = hardStop ? (gapStop ? Math.min(stop, bar.open) : stop) : Math.min(bar.open, trailPx);
      if (hardStop && trailStop) exit = gapStop ? Math.min(stop, bar.open) : stop;
      break;
    }
    const allowTarget = target != null && !(conservative && i === fill) && name !== "chandelier" && name !== "ema20" && !timeOnly;
    if (allowTarget && bar.high >= (target as number)) {
      exit = target as number;
      break;
    }
    if (name === "ema20" && i > fill) {
      const line = ema20[i];
      if (line != null && bar.close < line) {
        exit = bar.close;
        break;
      }
    }
    if (i === last) exit = bar.close;
  }
  return (exit - fillPx) / risk - (cost * fillPx) / risk;
}

/** Fixed-percent stop and a fixed-R target. `sameBar` is the scanner rule (stop wins on the fill bar). A close-fill passes false so the fill bar is not reused. */
function fixedExit(
  bars: Bar[],
  fill: number,
  fillPx: number,
  riskPct: number,
  targetR: number,
  cost: number,
  sameBar: boolean,
): { r: number; exitIndex: number } | null {
  const risk = fillPx * riskPct;
  if (!(risk > 0) || !(fillPx > 0)) return null;
  const stop = fillPx * (1 - riskPct);
  const target = fillPx + targetR * risk;
  const start = sameBar ? fill : fill + 1;
  const last = Math.min(bars.length - 1, fill + 15);
  if (start > last) return null;
  let exit = bars[last].close;
  let exitIndex = last;
  for (let i = start; i <= last; i += 1) {
    const bar = bars[i];
    const gapStop = bar.open <= stop;
    if (gapStop || bar.low <= stop) {
      exit = gapStop ? Math.min(stop, bar.open) : stop;
      exitIndex = i;
      break;
    }
    if (bar.high >= target) {
      exit = target;
      exitIndex = i;
      break;
    }
  }
  return { r: (exit - fillPx) / risk - (cost * fillPx) / risk, exitIndex };
}

function percentiles(sorted: number[]): { p05: number; p25: number; p50: number; p75: number; p95: number; avg: number; sharePositive: number } {
  return {
    p05: quantile(sorted, 0.05),
    p25: quantile(sorted, 0.25),
    p50: quantile(sorted, 0.5),
    p75: quantile(sorted, 0.75),
    p95: quantile(sorted, 0.95),
    avg: mean(sorted) ?? NaN,
    sharePositive: sorted.filter((n) => n > 0).length / Math.max(1, sorted.length),
  };
}

function horizons(bars: Bar[], fill: number, fillPx: number, risk: number) {
  const out: Record<string, number | null> = {};
  for (const h of [5, 10, 15]) {
    const end = fill + h;
    if (end >= bars.length || !(risk > 0)) {
      out[`mfe${h}`] = null;
      out[`mae${h}`] = null;
      out[`fwd${h}`] = null;
      continue;
    }
    let hi = -Infinity;
    let lo = Infinity;
    for (let i = fill + 1; i <= end; i += 1) {
      hi = Math.max(hi, bars[i].high);
      lo = Math.min(lo, bars[i].low);
    }
    out[`mfe${h}`] = (hi - fillPx) / risk;
    out[`mae${h}`] = (lo - fillPx) / risk;
    out[`fwd${h}`] = (bars[end].close - fillPx) / risk;
  }
  return out;
}

type Replay = {
  date: string;
  symbol: string;
  sector: string;
  sample: "in" | "out";
  grade: string;
  gradeV2: string;
  setup: string;
  regime: string;
  score: number;
  rawV1: number;
  scoreV2: number;
  riskPct: number;
  costR: number;
  tp1Pct: number | null;
  tp1R: number | null;
  tp1UnderCost: boolean;
  sameBarTarget: boolean;
  filledThrough: boolean;
  quarantine: boolean;
  hubc: boolean;
  risk: number;
  part: Record<string, number>;
  path: Record<string, number | null>;
  exits: Record<string, number | null>;
  shardR: number | null;
};

function bucket(kind: string, verified: boolean): string {
  if (verified) return `verified ${kind}`;
  return kind;
}

async function loadShards(): Promise<Tagged[]> {
  const rows: Tagged[] = [];
  for (const file of ["shard-0.json", "shard-1.json"]) {
    const payload = JSON.parse(await readFile(`${OUT}/${file}`, "utf8")) as Record<string, Tagged[]>;
    rows.push(...(payload[String(WEEKLY_SLOPE_ATR)] ?? payload["0.02"] ?? []));
  }
  return rows;
}

function table(headers: string[], lines: string[]): string {
  return ["| " + headers.join(" | ") + " |", "|" + headers.map(() => "---").join("|") + "|", ...lines].join("\n");
}

function gapCsv(gaps: SuspectGap[]): string {
  return ["symbol,date,gapPct,kind,verified,factor,matchedRatio,matchError,volume,priorAvgVolume", ...gaps.map((gap) => [gap.symbol, gap.time, gap.gapPct, gap.kind, gap.verified, gap.factor ?? "", gap.matchedRatio ?? "", gap.matchError ?? "", gap.volume, gap.priorAvgVolume].join(","))].join("\n");
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const rng = mulberry32(20261124);
  const cache = JSON.parse(await readFile(`${OUT}/bars-${SESSION}.json`, "utf8")) as {
    bench: Bar[];
    names: { symbol: string; name: string; sector: string; bars: Bar[] }[];
  };
  const sections: string[] = ["# Research pass", "", "V1 stays the default. V2 weights were not changed. Settings were not changed.", ""];

  const gaps: SuspectGap[] = [];
  const rawBy = new Map<string, Bar[]>();
  const adjBy = new Map<string, Bar[]>();
  const sectorOf = new Map<string, string>();
  const volRank: { symbol: string; avg: number; sector: string }[] = [];
  const legacy: { symbol: string; time: string; gapPct: number; ratio: number; volume: number; priorAvg: number; verified: boolean }[] = [];
  for (const item of cache.names) {
    if (item.bars.length < 250) continue;
    rawBy.set(item.symbol, item.bars);
    adjBy.set(item.symbol, adjustBars(item.bars, item.symbol));
    sectorOf.set(item.symbol, item.sector);
    gaps.push(...suspectGaps(item.symbol, item.bars));
    for (const flag of flagCorporateGaps(item.symbol, item.bars)) {
      const i = item.bars.findIndex((bar) => bar.time === flag.time);
      let prior = 0;
      let n = 0;
      for (let j = i - 1; j >= 1 && n < 20; j -= 1) {
        prior += item.bars[j].volume;
        n += 1;
      }
      legacy.push({
        symbol: flag.symbol,
        time: flag.time,
        gapPct: flag.gapPct,
        ratio: flag.matchedRatio,
        volume: i >= 0 ? item.bars[i].volume : 0,
        priorAvg: n ? prior / n : 0,
        verified: flag.verified,
      });
    }
    const tail = item.bars.slice(-60);
    const avg = tail.reduce((s, b) => s + b.volume, 0) / Math.max(1, tail.length);
    volRank.push({ symbol: item.symbol, avg, sector: item.sector });
  }
  volRank.sort((a, b) => b.avg - a.avg);
  const liquid = new Set(volRank.slice(0, 40).map((row) => row.symbol));
  const unverified = gaps.filter((gap) => !gap.verified);
function displayKind(gap: SuspectGap): string {
  if (gap.verified) return `verified ${gap.kind}`;
  const tight = gap.matchError != null && gap.matchError <= 0.01 && gap.gapPct < 0;
  if (tight && (gap.matchedRatio ?? 0) >= 2) return "tight split";
  if (tight) return "tight small bonus";
  if (gap.kind === "halt") return "halt or zero-volume";
  if (gap.gapPct < 0 && Math.abs(gap.gapPct) <= 30) return "down, no tight ratio (cash, right, or circuit)";
  if (gap.gapPct < 0) return "large down, no tight ratio";
  return "up gap (news or data)";
}
  const kindCount = new Map<string, { n: number; vol: number[] }>();
  for (const gap of gaps) {
    const key = displayKind(gap);
    const cell = kindCount.get(key) ?? { n: 0, vol: [] };
    cell.n += 1;
    cell.vol.push(gap.priorAvgVolume);
    kindCount.set(key, cell);
  }
  const sizeBands = [
    ["7.5 to 12", (g: SuspectGap) => Math.abs(g.gapPct) > 7.5 && Math.abs(g.gapPct) <= 12],
    ["12 to 20", (g: SuspectGap) => Math.abs(g.gapPct) > 12 && Math.abs(g.gapPct) <= 20],
    ["20 to 40", (g: SuspectGap) => Math.abs(g.gapPct) > 20 && Math.abs(g.gapPct) <= 40],
    ["over 40", (g: SuspectGap) => Math.abs(g.gapPct) > 40],
  ] as const;
  sections.push("## A. Corporate actions", "");
  sections.push("Live scans and this research both call `adjustBars` in [src/lib/adjust.ts](src/lib/adjust.ts). `loadEod` applies it before a symbol is scored. The historical route has no adjusted switch. The cache stays raw.", "");
  sections.push("To add a later split or bonus: read the PSX notice, check the raw open and low against prior close divided by the ratio, append one row to `src/lib/corporate-actions.json` (symbol, exDate, ratio, type, source), and re-run the adjust tests. Do not put cash in that file. A ratio guess with no notice stays unverified and is quarantined for 250 sessions.", "");
  sections.push(`Open gaps wider than 7.5%: ${gaps.length}. Unverified: ${unverified.length}. The 2,572 figure is a different filter and is counted below: a down gap over 12% whose open or close factor matches a clean share ratio within 1%. A 6% ratio band is not used as a guess. It calls an ordinary 10–15% down day a bonus, because 1.10 to 1.30 cover that range.`, "");
  sections.push(table(
    ["Guess", "N", "Median prior volume"],
    [...kindCount.entries()].sort((a, b) => b[1].n - a[1].n).map(([k, cell]) => {
      const vols = [...cell.vol].sort((a, b) => a - b);
      return `| ${k} | ${cell.n} | ${Math.round(quantile(vols, 0.5)).toLocaleString("en-US")} |`;
    }),
  ), "");
  sections.push(table(["Open gap", "All", "Unverified", "Of which top-40 by volume"], sizeBands.map(([label, pred]) => {
    const all = gaps.filter(pred);
    const rest = all.filter((gap) => !gap.verified);
    const hot = rest.filter((gap) => liquid.has(gap.symbol));
    return `| ${label}% | ${all.length} | ${rest.length} | ${hot.length} |`;
  })), "");
  sections.push("Kind is a guess, not a notice. `tight split` / `tight small bonus` means the open factor is within 1% of a clean ratio. A tight 1.15 on a liquid name is still usually a down day, not a bonus: the ratio is necessary, not sufficient. `down, no tight ratio` is where a cash dividend or a right would sit, and also where a circuit day sits. Nothing was added to the json except the SYS 2022 row.", "");
  const legacyOpen = legacy.filter((row) => !row.verified);
  const legacyBands = [
    ["12 to 20", (g: { gapPct: number }) => Math.abs(g.gapPct) <= 20],
    ["20 to 40", (g: { gapPct: number }) => Math.abs(g.gapPct) > 20 && Math.abs(g.gapPct) <= 40],
    ["over 40", (g: { gapPct: number }) => Math.abs(g.gapPct) > 40],
  ] as const;
  sections.push(`### The 2,572 clean-ratio gaps`, "");
  sections.push(`flagCorporateGaps, down more than 12%, clean ratio within 1%: ${legacy.length}. Unverified: ${legacyOpen.length}. Median prior 20-day volume ${Math.round(quantile(legacyOpen.map((row) => row.priorAvg).sort((a, b) => a - b), 0.5)).toLocaleString("en-US")}.`, "");
  sections.push(table(
    ["Open gap", "Unverified", "Median prior volume"],
    legacyBands.map(([label, pred]) => {
      const rows = legacyOpen.filter(pred);
      const vols = rows.map((row) => row.priorAvg).sort((a, b) => a - b);
      return `| ${label}% | ${rows.length} | ${rows.length ? Math.round(quantile(vols, 0.5)).toLocaleString("en-US") : "—"} |`;
    }),
  ), "");
  const ratioCounts = new Map<string, number>();
  for (const row of legacyOpen) ratioCounts.set(String(row.ratio), (ratioCounts.get(String(row.ratio)) ?? 0) + 1);
  sections.push(table(
    ["Clean ratio", "Unverified N"],
    [...ratioCounts.entries()].sort((a, b) => b[1] - a[1]).map(([ratio, n]) => `| ${ratio} | ${n} |`),
  ), "");
  sections.push("Most of these ratios are 1.15–1.30. That is the same shape as a two-day slide, so they were not written into corporate-actions.json. The liquid names in the next table are the ones a notice would have to confirm before a ratio is applied.", "");
  const hotLines = unverified
    .filter((gap) => liquid.has(gap.symbol))
    .sort((a, b) => Math.abs(b.gapPct) - Math.abs(a.gapPct))
    .slice(0, 40)
    .map((gap) => `| ${gap.symbol} | ${gap.time} | ${gap.gapPct.toFixed(2)} | ${fmt(gap.factor, 3)} | ${gap.matchedRatio ?? "—"} | ${gap.matchError == null ? "—" : (gap.matchError * 100).toFixed(1) + "%"} | ${gap.kind} | ${Math.round(gap.priorAvgVolume).toLocaleString("en-US")} |`);
  sections.push(table(["Symbol", "Date", "Gap %", "Factor", "Nearest ratio", "Error", "Guess", "Prior avg vol"], hotLines), "");

  const sys = rawBy.get("SYS") ?? [];
  const sysI = sys.findIndex((bar) => bar.time === "2022-03-31");
  if (sysI > 0) {
    const prev = sys[sysI - 1].close;
    const open = sys[sysI].open;
    const low = sys[sysI].low;
    const shareOnly = prev / 2;
    const withCash = (prev - 5) / 2;
    sections.push("### SYS 2022-03-31", "");
    sections.push(`Prior close ${prev.toFixed(2)}, open ${open.toFixed(2)} (${((open / prev - 1) * 100).toFixed(2)}%), low ${low.toFixed(2)}. A 30% bonus would print near ${ (prev / 1.3).toFixed(2) }, and it does not. A 100% bonus (factor 2) is ${shareOnly.toFixed(2)}. The low equals (prior close − Rs 5) / 2 = ${withCash.toFixed(2)} to the paisa. The FY2022 directors' report records a 100% bonus for 2021 and a Rs 5 cash dividend. The row is now in corporate-actions.json with ratio 2. Cash is not removed. Open versus the share-only theoretical is ${((open / shareOnly - 1) * 100).toFixed(2)}%, so this failed the 1% open rule; the low is what identifies it.`, "");
  }
  function residual(symbol: string, exDate: string, ratio: number) {
    const bars = rawBy.get(symbol) ?? [];
    const i = bars.findIndex((bar) => bar.time >= exDate);
    if (i <= 0) return `${symbol}: print missing`;
    const theoretical = bars[i - 1].close / ratio;
    const open = bars[i].open;
    const flat = bars[i].high === bars[i].low;
    return `${symbol} ${bars[i].time}: prior ${bars[i - 1].close.toFixed(2)} / ${ratio} = ${theoretical.toFixed(2)}, open ${open.toFixed(2)}, residual ${((open / theoretical - 1) * 100).toFixed(2)}%. Range ${flat ? "zero (locked print)" : `${(bars[i].high - bars[i].low).toFixed(2)}`}.`;
  }
  sections.push("### Why a verified ratio can still leave 4–6%", "");
  sections.push(residual("LUCK", "2025-04-28", 5), "");
  sections.push(residual("MARI", "2024-09-16", 9), "");
  sections.push("The adjustment divides history before the ex-date. It does not rewrite the ex-date open. A positive residual means the first ex print traded above the ratio-adjusted prior close. A missed cash dividend would push that print down, not up, so these leftovers are not unpaid cash. MARI's ex session is a single locked price, so the tape never shows a trade at the theoretical 393. The ratio stays the notice ratio. The residual is left in the price on purpose.", "");

  const quarantine = new Map<string, number[]>();
  for (const gap of unverified) {
    const list = quarantine.get(gap.symbol) ?? [];
    list.push(gap.index);
    quarantine.set(gap.symbol, list);
  }
  const indexOf = new Map<string, Map<string, number>>();
  for (const [symbol, bars] of rawBy) {
    indexOf.set(symbol, new Map(bars.map((bar, index) => [bar.time, index])));
  }
  const inWindow = (symbol: string, date: string) => {
    const at = indexOf.get(symbol)?.get(date);
    const starts = quarantine.get(symbol);
    if (at == null || !starts) return false;
    return starts.some((start) => at >= start && at < start + QUARANTINE_SESSIONS);
  };

  sections.push("### Quarantine", "");
  sections.push("A literal 7.5% open gap, held for 250 sessions, is the rule as specified. On the last session it is active for almost every name, because 7.5–10% opens are ordinary circuit prints (the rulebook is 7.5% or Re 1, and the tape also shows a 10% band). That version is the first table. It does not rebuild indicators.", "");
  sections.push("The live badge is narrower. It fires only when the open is beyond max(10%, Re 1 / prior close) plus half a percent, and the date is not a verified ex-date. A limit-up day is not a corporate action. V1 points are still unchanged. The row stays on the scan with `Corporate action suspected` and Not actionable.", "");

  const tagged = dedup(await loadShards());
  const qOn = tagged.filter((row) => !inWindow(row.symbol, row.date));
  const qDrop = tagged.filter((row) => inWindow(row.symbol, row.date));
  const filledOf = (rows: Tagged[]) => rows.filter((row) => row.sim.filled && row.sim.r != null).map((row) => ({ date: row.date, r: row.sim.r as number }));
  const lineMean = (label: string, rows: Tagged[]) => {
    const xs = filledOf(rows);
    const [lo, hi, dates] = clusterCi(xs, rng);
    return `| ${label} | ${rows.length} | ${xs.length} | ${dates} | ${fmt(mean(xs.map((row) => row.r)))} | ${ciText(lo, hi)} |`;
  };
  sections.push(table(
    ["Book", "Signals", "Fills", "Dates", "Mean R", "95% CI"],
    [
      lineMean("Quarantine off, all", tagged),
      lineMean("Quarantine on, all", qOn),
      lineMean("Dropped by quarantine", qDrop),
      lineMean("Off, in-sample", tagged.filter((row) => row.sample === "in")),
      lineMean("On, in-sample", qOn.filter((row) => row.sample === "in")),
      lineMean("Off, out-of-sample", tagged.filter((row) => row.sample === "out")),
      lineMean("On, out-of-sample", qOn.filter((row) => row.sample === "out")),
    ],
  ), "");
  sections.push("This filter uses the already simulated R of the published de-duplicated book. It does not rebuild indicators. SYS 2022 is verified now, so its window is not in the drop. Other unverified holes still are.", "");
  function windowFor(pred: (gap: SuspectGap) => boolean) {
    const map = new Map<string, number[]>();
    for (const gap of unverified) {
      if (!pred(gap)) continue;
      const list = map.get(gap.symbol) ?? [];
      list.push(gap.index);
      map.set(gap.symbol, list);
    }
    return (symbol: string, date: string) => {
      const at = indexOf.get(symbol)?.get(date);
      const starts = map.get(symbol);
      if (at == null || !starts) return false;
      return starts.some((start) => at >= start && at < start + QUARANTINE_SESSIONS);
    };
  }
  const liveWindow = windowFor((gap) => Math.abs(gap.gapPct) / 100 > actionGapLimit(gap.prevClose));
  const wide12 = windowFor((gap) => Math.abs(gap.gapPct) > 12);
  const wide20 = windowFor((gap) => Math.abs(gap.gapPct) > 20);
  const sensitivity = (label: string, hit: (symbol: string, date: string) => boolean) => {
    const kept = tagged.filter((row) => !hit(row.symbol, row.date));
    const dropped = tagged.filter((row) => hit(row.symbol, row.date));
    return [lineMean(`${label}, kept`, kept), lineMean(`${label}, dropped`, dropped)];
  };
  let liveNames = 0;
  let literalNames = 0;
  for (const [symbol, bars] of rawBy) {
    const last = bars[bars.length - 1]?.time;
    if (!last) continue;
    if (liveWindow(symbol, last)) liveNames += 1;
    if (inWindow(symbol, last)) literalNames += 1;
  }
  sections.push(`Names still inside a 250-session window on ${SESSION}: literal 7.5% → ${literalNames} of ${rawBy.size}. Live rule (10% or Re 1) → ${liveNames} of ${rawBy.size}.`, "");
  sections.push(table(
    ["Window", "Signals", "Fills", "Dates", "Mean R", "95% CI"],
    [
      ...sensitivity("Live 10% or Re 1", liveWindow),
      ...sensitivity("Open gap over 12%", wide12),
      ...sensitivity("Open gap over 20%", wide20),
    ],
  ), "");

  sections.push("## F. The 20-name Phase 1 table, fills not signals", "");
  sections.push("The earlier grade table counted signals. V1 A/B on that 20-name file is 8 signals and 4 fills. The mean of those 4 fills is the +0.61R figure. Weighting the grade averages by the 8 signals produced +0.70R and is withdrawn.", "");
  const phaseCsv = async (file: string) => {
    const text = await readFile(`${OUT}/${file}`, "utf8");
    const lines = text.trim().split("\n").slice(1);
    const groups = new Map<string, { date: string; r: number }[]>();
    const signals = new Map<string, number>();
    let ab: { date: string; r: number }[] = [];
    for (const line of lines) {
      const [date, , , grade, , , , , filled, r] = line.split(",");
      signals.set(grade, (signals.get(grade) ?? 0) + 1);
      if (filled !== "true" || r === "") continue;
      const item = { date, r: Number(r) };
      const list = groups.get(grade) ?? [];
      list.push(item);
      groups.set(grade, list);
      if (grade === "A" || grade === "B") ab.push(item);
    }
    const rows = [...groups.entries()].sort().map(([grade, xs]) => {
      const [lo, hi, dates] = clusterCi(xs, rng);
      return `| ${grade} | ${signals.get(grade) ?? 0} | ${xs.length} | ${dates} | ${fmt(mean(xs.map((row) => row.r)), 3)} | ${ciText(lo, hi)} |`;
    });
    const all = [...groups.values()].flat();
    const [lo, hi, dates] = clusterCi(all, rng);
    const [ablo, abhi] = clusterCi(ab, rng);
    rows.push(`| All filled | ${lines.length} | ${all.length} | ${dates} | ${fmt(mean(all.map((row) => row.r)), 3)} | ${ciText(lo, hi)} |`);
    rows.push(`| A/B fills only |  | ${ab.length} |  | ${fmt(mean(ab.map((row) => row.r)), 3)} | ${ciText(ablo, abhi)} |`);
    return rows;
  };
  sections.push("Before the four Phase 1 fixes:", "");
  sections.push(table(["Grade", "Signals", "Fills", "Dates", "Mean R", "95% CI"], await phaseCsv("trades-before.csv")), "");
  sections.push("After the fixes, same 20 names:", "");
  sections.push(table(["Grade", "Signals", "Fills", "Dates", "Mean R", "95% CI"], await phaseCsv("trades-after.csv")), "");
  sections.push("CIs are a date-cluster bootstrap. Fills on the same day move together. This is not a CI for the full All Share book.", "");

  sections.push("## D. Why V1 almost never prints A", "");
  const byYear = new Map<string, number[]>();
  const v2Year = new Map<string, number[]>();
  let cap59 = 0;
  let cap69 = 0;
  let cap74 = 0;
  let at75 = 0;
  for (const row of tagged) {
    const year = row.date.slice(0, 4);
    const list = byYear.get(year) ?? [];
    list.push(row.score);
    byYear.set(year, list);
    const v2 = Math.max(0, Math.min(100, row.parts.context + row.parts.regime + row.parts.volume + row.parts.adx + row.parts.setup + row.parts.rs));
    const vlist = v2Year.get(year) ?? [];
    vlist.push(v2);
    v2Year.set(year, vlist);
    if (row.score >= 75) at75 += 1;
    if (row.score === 59) cap59 += 1;
    if (row.score === 69) cap69 += 1;
    if (row.score === 74) cap74 += 1;
  }
  const yearLines = [...byYear.keys()].sort().map((year) => {
    const xs = [...(byYear.get(year) ?? [])].sort((a, b) => a - b);
    const ys = [...(v2Year.get(year) ?? [])].sort((a, b) => a - b);
    return `| ${year} | ${xs.length} | ${fmt(quantile(xs, 0.5), 0)} | ${fmt(quantile(xs, 0.9), 0)} | ${xs.filter((n) => n >= 75).length} | ${fmt(quantile(ys, 0.5), 0)} | ${fmt(quantile(ys, 0.9), 0)} | ${ys.filter((n) => n >= 75).length} |`;
  });
  sections.push(table(["Year", "De-duped signals", "V1 p50", "V1 p90", "V1 ≥ 75", "V2 p50", "V2 p90", "V2 ≥ 75"], yearLines), "");
  sections.push(`On this de-duplicated book, V1 scores sitting exactly on a cap: 59 → ${cap59}, 69 → ${cap69}, 74 → ${cap74}. Scores at or above 75: ${at75}. Grade A needs 75. The caps (room under 1.5R, ADX under 18, wrong side of EMA 50, or a stop wider than one circuit → 59; late RSI → 69; thin trigger volume or RS the wrong way → 74) make A unreachable whenever any one of them fires. V2 has no those caps, which is why V2 can print A while V1 does not. That is not evidence V2 A is better. Rank-based grades are reported on the replay below and were not adopted.`, "");

  function shardGroups(title: string, key: (row: Tagged) => string) {
    const lines: string[] = [];
    for (const sample of ["in", "out"] as const) {
      const pool = tagged.filter((row) => row.sample === sample);
      const map = new Map<string, Tagged[]>();
      for (const row of pool) {
        const name = key(row) || "Unclassified";
        const list = map.get(name) ?? [];
        list.push(row);
        map.set(name, list);
      }
      const ranked = [...map.entries()].sort((a, b) => b[1].length - a[1].length);
      const shown = ranked.filter(([, rows]) => rows.length >= 40).slice(0, 16);
      const hidden = ranked.filter((entry) => !shown.includes(entry));
      for (const [name, rows] of shown) lines.push(lineMean(`${sample} ${name}`, rows));
      if (hidden.length) lines.push(lineMean(`${sample} other (${hidden.length})`, hidden.flatMap(([, rows]) => rows)));
    }
    sections.push(`### ${title}, shard R, in-sample and out-of-sample`, "");
    sections.push("These are the published fills, not a new simulation. A slice under 40 signals is folded into other.", "");
    sections.push(table(["Slice", "Signals", "Fills", "Dates", "Mean R", "95% CI"], lines), "");
  }
  shardGroups("Regime", (row) => row.regime);
  shardGroups("Sector", (row) => row.sector);

  sections.push("## E. Portfolio, max 5", "");
  sections.push("The published 16,590 skips are fill attempts that arrived while 5 positions were already open, or while that same symbol was already open. Selection that day was alphabetical by symbol, not by score. Each taken fill risks 1% of equity.", "");
  function portfolio(rows: Tagged[], mode: "alpha" | "score" | "random") {
    const filled = rows.filter((row) => row.sim.filled && row.sim.r != null && row.sim.fillTime && row.sim.exitTime);
    const byFill = new Map<string, Tagged[]>();
    for (const row of filled) {
      const list = byFill.get(row.sim.fillTime) ?? [];
      list.push(row);
      byFill.set(row.sim.fillTime, list);
    }
    const days = [...new Set(filled.flatMap((row) => [row.sim.fillTime, row.sim.exitTime]))].sort();
    let equity = 1;
    let peak = 1;
    let maxDd = 0;
    const open: { symbol: string; exit: string; r: number; budget: number }[] = [];
    let taken = 0;
    let skipFull = 0;
    let skipSame = 0;
    const yearEnd = new Map<string, number>();
    const local = mulberry32(mode === "random" ? 99 : 7);
    for (const day of days) {
      const still = open.filter((pos) => pos.exit > day);
      for (const pos of open) if (pos.exit <= day) equity += pos.budget * pos.r;
      open.length = 0;
      open.push(...still);
      peak = Math.max(peak, equity);
      maxDd = Math.min(maxDd, equity / peak - 1);
      let todays = [...(byFill.get(day) ?? [])];
      if (mode === "score") todays.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
      else if (mode === "alpha") todays.sort((a, b) => (a.symbol < b.symbol ? -1 : 1));
      else {
        for (let i = todays.length - 1; i > 0; i -= 1) {
          const j = Math.floor(local() * (i + 1));
          const swap = todays[i];
          todays[i] = todays[j];
          todays[j] = swap;
        }
      }
      for (const row of todays) {
        if (open.some((pos) => pos.symbol === row.symbol)) {
          skipSame += 1;
          continue;
        }
        if (open.length >= 5) {
          skipFull += 1;
          continue;
        }
        open.push({ symbol: row.symbol, exit: row.sim.exitTime, r: row.sim.r as number, budget: equity * 0.01 });
        taken += 1;
      }
      yearEnd.set(day.slice(0, 4), equity);
    }
    for (const pos of open) equity += pos.budget * pos.r;
    peak = Math.max(peak, equity);
    maxDd = Math.min(maxDd, equity / peak - 1);
    const first = days[0] ?? SESSION;
    const last = days[days.length - 1] ?? SESSION;
    const years = Math.max(0.25, (Date.parse(last) - Date.parse(first)) / (365.25 * 86400000));
    const cagr = equity > 0 ? Math.pow(equity, 1 / years) - 1 : -1;
    return { taken, skipFull, skipSame, equity, maxDd, cagr, perYear: taken / years, yearEnd, years };
  }
  const books = (["alpha", "score", "random"] as const).map((mode) => ({ mode, ...portfolio(tagged, mode) }));
  sections.push(table(
    ["Rule", "Taken", "Skipped full", "Skipped same name", "End equity", "Max DD", "CAGR", "Trades / year"],
    books.map((book) => `| ${book.mode} | ${book.taken} | ${book.skipFull} | ${book.skipSame} | ${book.equity.toFixed(3)} | ${fmt(book.maxDd * 100)}% | ${fmt(book.cagr * 100)}% | ${fmt(book.perYear, 1)} |`),
  ), "");
  sections.push("Alphabetical is what produced the published skip count (full + same name). Score-ranked takes the highest V1 score among fills that day. Random shuffles that day's fills. None of these cleared a reason to change the live book: end equity is below the start in every rule on this sample, and the CIs on the trade R above already sit on or under zero.", "");
  const years = [...new Set(books.flatMap((book) => [...book.yearEnd.keys()]))].sort();
  sections.push(table(
    ["Year", "Alphabetical", "Score-ranked", "Random"],
    years.map((year) => `| ${year} | ${books.map((book) => (book.yearEnd.get(year) ?? 1).toFixed(3)).join(" | ")} |`),
  ), "");
  sections.push("The year number is equity after that year's last marked day, still with open risk not yet closed. The end-equity row above closes whatever is left.", "");

  if (!REPLAY) {
    await writeFile(`${OUT}/gap-triage.csv`, gapCsv(gaps));
    await writeFile(`${OUT}/research.md`, sections.join("\n"));
    console.log("wrote research without replay");
    return;
  }

  sections.push("## B. Entry path versus the exit", "");
  sections.push("MFE, MAE and forward return use the sessions after the fill, whether or not the trade had already stopped out. They are in R versus the scanner risk. The exit variants then apply their own rule to the same fill. Gross uses cost 0. Net uses 0.5% of the fill price, converted to R as cost × fill / risk.", "");
  sections.push("Current target rule: a buy-stop fills at max(entry, that bar's open). If that price is already through a target, the trade is closed on the fill bar for 0R before cost. Otherwise a target touch on the fill bar counts, and a same-bar stop wins if both are touched. The conservative variant ignores a target on the fill bar. The stop still counts.", "");

  const wanted = new Map<string, Tagged[]>();
  for (const row of tagged) {
    const list = wanted.get(row.symbol) ?? [];
    list.push(row);
    wanted.set(row.symbol, list);
  }
  const replays: Replay[] = [];
  let done = 0;
  let missed = 0;
  for (const [symbol, jobs] of wanted) {
    const bars = adjBy.get(symbol);
    if (!bars) continue;
    const ema20 = ema(bars.map((bar) => bar.close), 20);
    const atrs = atr(bars, 14);
    const at = indexOf.get(symbol);
    for (const job of jobs) {
      const signal = at?.get(job.date);
      if (signal == null) {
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
      done += 1;
      if (done % 2000 === 0) console.error(`replay ${done}/${tagged.length}`);
      if (!row || row.entry == null || row.stop == null || row.risk == null || !(row.risk > 0)) {
        missed += 1;
        continue;
      }
      const plan: Plan = { entry: row.entry, stop: row.stop, risk: row.risk, tp1: row.tp1, tp2: row.tp2, tp3: row.tp3 };
      const fill = findFill(symbol, bars, signal, plan.entry);
      if (!fill) continue;
      const part: Record<string, number> = {};
      for (const piece of row.parts) part[piece.id] = piece.points;
      part.regime = row.v2Parts?.regime ?? job.parts.regime;
      part.volume = row.v2Parts?.volume ?? job.parts.volume;
      part.setup = row.v2Parts?.setup ?? job.parts.setup;
      part.rs = job.parts.rs;
      const names: ExitName[] = ["tp1", "tp2", "tp3", "r15", "r2", "r3", "chandelier", "ema20", "time10", "tp1-conservative"];
      const targetFor = (name: ExitName): number | null => {
        if (name === "tp1" || name === "tp1-conservative") return plan.tp1;
        if (name === "tp2") return plan.tp2;
        if (name === "tp3") return plan.tp3;
        if (name === "r15") return plan.entry + 1.5 * plan.risk;
        if (name === "r2") return plan.entry + 2 * plan.risk;
        if (name === "r3") return plan.entry + 3 * plan.risk;
        return null;
      };
      const exits: Record<string, number | null> = {};
      for (const name of names) {
        exits[`${name}|net`] = runExit(symbol, bars, fill.index, fill.px, plan.stop, plan.risk, targetFor(name), name, COST, atrs[signal] ?? null, ema20);
        exits[`${name}|gross`] = runExit(symbol, bars, fill.index, fill.px, plan.stop, plan.risk, targetFor(name), name, 0, atrs[signal] ?? null, ema20);
      }
      const cash = CASH.find((item) => item.symbol === symbol);
      const exitTime = job.sim.exitTime;
      const hubc = Boolean(cash && job.sim.fillTime < cash.exDate && exitTime >= cash.exDate);
      replays.push({
        date: job.date,
        symbol,
        sector: job.sector,
        sample: job.sample,
        grade: row.grade,
        gradeV2: job.gradeV2,
        setup: row.setup,
        regime: job.regime,
        score: row.score,
        rawV1: sumParts(row.parts),
        scoreV2: Math.max(0, Math.min(100, (row.scoreV2Base ?? 0) + job.parts.rs)),
        riskPct: plan.risk / plan.entry,
        costR: (COST * fill.px) / plan.risk,
        tp1Pct: plan.tp1 == null ? null : ((plan.tp1 - plan.entry) / plan.entry) * 100,
        tp1R: plan.tp1 == null ? null : (plan.tp1 - plan.entry) / plan.risk,
        tp1UnderCost: plan.tp1 != null && plan.tp1 - fill.px < COST * fill.px,
        sameBarTarget: plan.tp1 != null && bars[fill.index].high >= plan.tp1,
        filledThrough: plan.tp1 != null && fill.px >= plan.tp1,
        quarantine: inWindow(symbol, job.date),
        hubc,
        risk: plan.risk,
        part,
        path: horizons(bars, fill.index, fill.px, plan.risk),
        exits,
        shardR: job.sim.r,
      });
    }
  }
  console.error(`replay kept ${replays.length} missed ${missed}`);

  const riskXs = replays.map((row) => ({ date: row.date, r: row.riskPct }));
  const costXs = replays.map((row) => ({ date: row.date, r: row.costR }));
  const [riskLo, riskHi] = clusterCi(riskXs, rng);
  const [costLo, costHi] = clusterCi(costXs, rng);
  sections.push(`Fills replayed: ${replays.length}. Missed plans: ${missed}.`, "");
  sections.push(`Average risk ${fmt((mean(replays.map((row) => row.riskPct)) ?? 0) * 100)}% of entry (95% CI ${ciText(riskLo == null ? null : riskLo * 100, riskHi == null ? null : riskHi * 100)}). Average cost ${fmt(mean(replays.map((row) => row.costR)))}R (95% CI ${ciText(costLo, costHi)}). N = ${replays.length}.`, "");

  const tpPct = replays.map((row) => row.tp1Pct).filter((n): n is number => n != null).sort((a, b) => a - b);
  const tpR = replays.map((row) => row.tp1R).filter((n): n is number => n != null).sort((a, b) => a - b);
  const under = replays.filter((row) => row.tp1UnderCost).length;
  sections.push(`TP1 distance, percent of entry: p10 ${fmt(quantile(tpPct, 0.1))} p25 ${fmt(quantile(tpPct, 0.25))} p50 ${fmt(quantile(tpPct, 0.5))} p75 ${fmt(quantile(tpPct, 0.75))} p90 ${fmt(quantile(tpPct, 0.9))} (N ${tpPct.length}).`, "");
  sections.push(`TP1 distance in R: p10 ${fmt(quantile(tpR, 0.1))} p25 ${fmt(quantile(tpR, 0.25))} p50 ${fmt(quantile(tpR, 0.5))} p75 ${fmt(quantile(tpR, 0.75))} p90 ${fmt(quantile(tpR, 0.9))}.`, "");
  sections.push(`Fills whose TP1 profit is smaller than the 0.5% round trip: ${under} of ${replays.length} (${fmt(replays.length ? (under / replays.length) * 100 : 0)}%). Fill bar already through TP1: ${replays.filter((row) => row.filledThrough).length}. Fill bar high tags TP1: ${replays.filter((row) => row.sameBarTarget).length}.`, "");

  const exitLines: string[] = [];
  for (const name of ["tp1", "tp1-conservative", "tp2", "tp3", "r15", "r2", "r3", "chandelier", "ema20", "time10"]) {
    for (const side of ["gross", "net"] as const) {
      const xs = replays
        .map((row) => ({ date: row.date, r: row.exits[`${name}|${side}`] }))
        .filter((row): row is { date: string; r: number } => row.r != null);
      const [lo, hi, dates] = clusterCi(xs, rng);
      const wins = xs.filter((row) => row.r > 0).length;
      exitLines.push(`| ${name} | ${side} | ${xs.length} | ${dates} | ${fmt((wins / Math.max(1, xs.length)) * 100)}% | ${fmt(mean(xs.map((row) => row.r)))} | ${ciText(lo, hi)} |`);
    }
  }
  sections.push(table(["Exit", "Cost", "Fills", "Dates", "Win", "Mean R", "95% CI"], exitLines), "");

  const pathLines: string[] = [];
  for (const key of ["mfe5", "mae5", "fwd5", "mfe10", "mae10", "fwd10", "mfe15", "mae15", "fwd15"]) {
    const xs = replays
      .map((row) => ({ date: row.date, r: row.path[key] ?? null }))
      .filter((row): row is { date: string; r: number } => row.r != null);
    const [lo, hi, dates] = clusterCi(xs, rng);
    pathLines.push(`| ${key} | ${xs.length} | ${dates} | ${fmt(mean(xs.map((row) => row.r)))} | ${ciText(lo, hi)} |`);
  }
  sections.push(table(["Path after fill", "N", "Dates", "Mean R", "95% CI"], pathLines), "");

  function sliceMean(label: string, rows: Replay[], pick: (row: Replay) => number | null) {
    const xs = rows.map((row) => ({ date: row.date, r: pick(row) })).filter((row): row is { date: string; r: number } => row.r != null);
    const [lo, hi, dates] = clusterCi(xs, rng);
    return `| ${label} | ${xs.length} | ${dates} | ${fmt(mean(xs.map((row) => row.r)))} | ${ciText(lo, hi)} |`;
  }
  const groupLines = (title: string, key: (row: Replay) => string) => {
    const map = new Map<string, Replay[]>();
    for (const row of replays) {
      const name = key(row);
      const list = map.get(name) ?? [];
      list.push(row);
      map.set(name, list);
    }
    const lines = [...map.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, 12)
      .map(([name, rows]) => sliceMean(name, rows, (row) => row.path.fwd10 ?? null));
    sections.push(`### 10-session forward R by ${title}`, "", table(["Slice", "N", "Dates", "Mean fwd R", "95% CI"], lines), "");
  };
  groupLines("V1 grade", (row) => `V1 ${row.grade}`);
  groupLines("V2 grade", (row) => `V2 ${row.gradeV2}`);
  groupLines("setup", (row) => row.setup);
  for (const sample of ["in", "out"] as const) {
    const source = replays.filter((row) => row.sample === sample);
    const writeGroup = (title: string, key: (row: Replay) => string) => {
      const map = new Map<string, Replay[]>();
      for (const row of source) {
        const name = key(row) || "Unclassified";
        const list = map.get(name) ?? [];
        list.push(row);
        map.set(name, list);
      }
      const ranked = [...map.entries()].sort((a, b) => b[1].length - a[1].length);
      const shown = ranked.filter(([, rows]) => rows.length >= 30).slice(0, 12);
      const lines = shown.map(([name, rows]) => sliceMean(`${sample} ${name}`, rows, (row) => row.path.fwd10 ?? null));
      sections.push(`### 10-session forward R by ${title}, ${sample === "in" ? "in-sample" : "out-of-sample"}`, "", table(["Slice", "N", "Dates", "Mean fwd R", "95% CI"], lines), "");
    };
    writeGroup("regime", (row) => row.regime);
    writeGroup("sector", (row) => row.sector);
  }

  function decileLines(label: string, value: (row: Replay) => number) {
    const ins = replays.filter((row) => row.sample === "in").map(value).sort((a, b) => a - b);
    const edges = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => quantile(ins, i / 10));
    const bucketOf = (score: number) => {
      let b = 0;
      for (let i = 0; i < edges.length; i += 1) if (score >= edges[i]) b = i;
      return b + 1;
    };
    const lines: string[] = [];
    for (const sample of ["in", "out"] as const) {
      for (let b = 1; b <= 10; b += 1) {
        const rows = replays.filter((row) => row.sample === sample && bucketOf(value(row)) === b);
        lines.push(sliceMean(`${sample} D${b}`, rows, (row) => row.path.fwd10 ?? null));
      }
    }
    sections.push(`### ${label} deciles, cuts fit on in-sample only`, "", table(["Decile", "N", "Dates", "Mean 10d R", "95% CI"], lines), "");
  }
  decileLines("V1 capped score", (row) => row.score);
  decileLines("V1 uncapped part sum", (row) => row.rawV1);
  decileLines("V2 score", (row) => row.scoreV2);

  const icRows = replays
    .filter((row) => row.path.fwd10 != null)
    .map((row) => ({ date: row.date, x: row.score, y: row.path.fwd10 as number, sample: row.sample, raw: row.rawV1, v2: row.scoreV2 }));
  const ic = (rows: typeof icRows, x: (row: (typeof icRows)[number]) => number) =>
    spearmanCi(rows.map((row) => ({ date: row.date, x: x(row), y: row.y })), rng);
  const icV1 = ic(icRows, (row) => row.x);
  const icRaw = ic(icRows, (row) => row.raw);
  const icV2 = ic(icRows, (row) => row.v2);
  const icOut = ic(icRows.filter((row) => row.sample === "out"), (row) => row.x);
  sections.push("### Spearman, score versus 10-session forward R", "");
  sections.push(table(
    ["Score", "N", "Dates", "rho", "95% CI"],
    [
      `| V1 capped | ${icV1.n} | ${icV1.dates} | ${fmt(icV1.rho, 3)} | ${ciText(icV1.lo, icV1.hi)} |`,
      `| V1 uncapped | ${icRaw.n} | ${icRaw.dates} | ${fmt(icRaw.rho, 3)} | ${ciText(icRaw.lo, icRaw.hi)} |`,
      `| V2 | ${icV2.n} | ${icV2.dates} | ${fmt(icV2.rho, 3)} | ${ciText(icV2.lo, icV2.hi)} |`,
      `| V1 capped, out-of-sample | ${icOut.n} | ${icOut.dates} | ${fmt(icOut.rho, 3)} | ${ciText(icOut.lo, icOut.hi)} |`,
    ],
  ), "");
  sections.push("The CI resamples whole dates. A rho whose interval contains zero is not a reason to retune. Weights stay as they are.", "");

  const componentIds = ["wslope", "wzero", "wema", "fi", "power", "impulse", "zone", "base", "ema200", "adx", "regime", "volume", "setup", "rs"];
  const compLines: string[] = [];
  for (const id of componentIds) {
    for (const sample of ["in", "out"] as const) {
      const rows = replays.filter((row) => row.sample === sample && row.path.fwd10 != null && row.part[id] != null);
      const on = rows.filter((row) => (row.part[id] ?? 0) > 0);
      const off = rows.filter((row) => (row.part[id] ?? 0) === 0);
      const rho = spearmanCi(rows.map((row) => ({ date: row.date, x: row.part[id] ?? 0, y: row.path.fwd10 as number })), rng);
      const [onLo, onHi] = clusterCi(on.map((row) => ({ date: row.date, r: row.path.fwd10 as number })), rng);
      const [offLo, offHi] = clusterCi(off.map((row) => ({ date: row.date, r: row.path.fwd10 as number })), rng);
      compLines.push(`| ${id} | ${sample} | ${on.length} | ${fmt(mean(on.map((row) => row.path.fwd10 as number)))} | ${ciText(onLo, onHi)} | ${off.length} | ${fmt(mean(off.map((row) => row.path.fwd10 as number)))} | ${ciText(offLo, offHi)} | ${fmt(rho.rho, 3)} | ${ciText(rho.lo, rho.hi)} |`);
    }
  }
  sections.push("### One component at a time, against 10-session forward R", "");
  sections.push("Points on versus points off. rho is the Spearman of that component's points with forward R. This is not a weight change.", "");
  sections.push(table(["Component", "Sample", "On N", "On mean", "On CI", "Off N", "Off mean", "Off CI", "rho", "rho CI"], compLines), "");

  const looLines: string[] = [];
  for (const id of componentIds) {
    for (const sample of ["in", "out"] as const) {
      const rows = replays.filter((row) => row.sample === sample && row.path.fwd10 != null);
      const only = spearmanCi(rows.map((row) => ({ date: row.date, x: row.part[id] ?? 0, y: row.path.fwd10 as number })), rng);
      const rest = spearmanCi(
        rows.map((row) => ({ date: row.date, x: row.rawV1 - (row.part[id] ?? 0), y: row.path.fwd10 as number })),
        rng,
      );
      looLines.push(`| ${id} | ${sample} | ${fmt(only.rho, 3)} | ${ciText(only.lo, only.hi)} | ${only.n} | ${fmt(rest.rho, 3)} | ${ciText(rest.lo, rest.hi)} |`);
    }
  }
  sections.push("### Add-one-in and leave-one-out on the continuous sum, not on grade A", "");
  sections.push(table(["Component", "Sample", "Only rho", "Only CI", "N", "Without rho", "Without CI"], looLines), "");

  sections.push("### Would rank-based grades help?", "");
  sections.push("Within each signal date the de-duplicated longs were ranked by V1 score. Top 10% versus the rest, out of sample, on 10-session forward R:", "");
  const byDate = new Map<string, Replay[]>();
  for (const row of replays) {
    const list = byDate.get(row.date) ?? [];
    list.push(row);
    byDate.set(row.date, list);
  }
  const top: Replay[] = [];
  const rest: Replay[] = [];
  for (const rows of byDate.values()) {
    const ordered = [...rows].sort((a, b) => b.score - a.score);
    const cut = Math.max(1, Math.ceil(ordered.length * 0.1));
    ordered.forEach((row, index) => (index < cut ? top : rest).push(row));
  }
  const topOut = top.filter((row) => row.sample === "out");
  const restOut = rest.filter((row) => row.sample === "out");
  sections.push(table(
    ["Slice", "N", "Dates", "Mean 10d R", "95% CI"],
    [sliceMean("OOS top 10% that day", topOut, (row) => row.path.fwd10 ?? null), sliceMean("OOS the other 90%", restOut, (row) => row.path.fwd10 ?? null)],
  ), "");
  sections.push("Adoption rule for this project: change a weight or the default only if the out-of-sample interval sits entirely above zero and there are at least 300 independent trades. Date clusters are the independence unit used here. The interval above is the evidence. No weight was changed.", "");

  sections.push("## A5. Cash dividend on the exit", "");
  sections.push("The only cash event checked against the raw tape is HUBC on 2022-10-11, Rs 15.50. The low that day is exactly the prior close 79.03 minus 15.50. HUBC has no share factor in corporate-actions.json, so 15.50 is in the same units as the planned risk. A holder who bought before the ex-date and was still in on the ex-date is credited `15.50 / risk` once. Selling on the ex-date still earns it: the buyer paid the ex price. A full dividend calendar is not in the feed. Other cash-or-right gaps were not credited and were not skipped.", "");
  const crossed = replays.filter((row) => row.hubc && row.shardR != null && row.risk > 0);
  const creditOf = (row: Replay) => (row.shardR as number) + 15.5 / row.risk;
  const bookAll = replays.filter((row) => row.shardR != null);
  const skipped = bookAll.filter((row) => !row.hubc);
  const credited = bookAll.map((row) => ({ date: row.date, r: row.hubc && row.risk > 0 ? creditOf(row) : (row.shardR as number) }));
  const cashLine = (label: string, xs: { date: string; r: number }[]) => {
    const [lo, hi, dates] = clusterCi(xs, rng);
    return `| ${label} | ${xs.length} | ${dates} | ${fmt(mean(xs.map((row) => row.r)))} | ${ciText(lo, hi)} |`;
  };
  sections.push(table(
    ["Variant", "N", "Dates", "Mean R", "95% CI"],
    [
      cashLine("Replay book, no dividend rule", bookAll.map((row) => ({ date: row.date, r: row.shardR as number }))),
      cashLine("Skip holds that cross the HUBC ex-date", skipped.map((row) => ({ date: row.date, r: row.shardR as number }))),
      cashLine("Credit Rs 15.50 on those holds", credited),
      cashLine("Crossing holds, uncredited", crossed.map((row) => ({ date: row.date, r: row.shardR as number }))),
      cashLine("Crossing holds, dividend added", crossed.map((row) => ({ date: row.date, r: creditOf(row) }))),
    ],
  ), "");
  sections.push(`Crossing HUBC holds in the replay: ${crossed.length}. Credit per trade is 15.50 divided by that trade's planned risk, not a fixed R.`, "");

  sections.push("## C. Baselines", "");
  sections.push("Baseline 2 is every de-duplicated long. Grade is ignored. That is the quarantine-off row in section A, gross of the later path study. The number is repeated here so it is not only a quarantine footnote.", "");
  sections.push(table(
    ["Baseline 2", "Signals", "Fills", "Dates", "Mean R", "95% CI"],
    [
      lineMean("All longs", tagged),
      lineMean("All longs, in-sample", tagged.filter((row) => row.sample === "in")),
      lineMean("All longs, out-of-sample", tagged.filter((row) => row.sample === "out")),
    ],
  ), "");

  const riskPct = quantile([...replays.map((row) => row.riskPct)].sort((a, b) => a - b), 0.5);
  const tp1R = quantile(tpR, 0.5);
  sections.push(`Random and the simple rules below use the median scanner risk, ${fmt(riskPct * 100)}% of the fill, and a 15-session time stop. Same-bar stop beats the target. Cost on the net rows is 0.5% of the fill, in R. The random book has no scanner target, so the grid is a fixed 1R, 2R and 3R. The scanner's own median TP1 is ${fmt(tp1R)}R; that distance is the extra column, not a tuned target.`, "");

  const strideDates = new Set(cache.bench.map((bar, index) => (index >= 250 && index % 5 === 0 ? bar.time : "")).filter((time) => time && time <= SESSION));
  type Pool = { r1: Float64Array; r2: Float64Array; r3: Float64Array; n: number };
  const pools = new Map<string, Pool>();
  const signalDates = [...new Set(tagged.map((row) => row.date))];
  for (const date of signalDates) {
    const rs1: number[] = [];
    const rs2: number[] = [];
    const rs3: number[] = [];
    for (const [symbol, bars] of adjBy) {
      const at = indexOf.get(symbol)?.get(date);
      if (at == null) continue;
      const px = bars[at].close;
      const a = fixedExit(bars, at, px, riskPct, 1, COST, false);
      const b = fixedExit(bars, at, px, riskPct, 2, COST, false);
      const c = fixedExit(bars, at, px, riskPct, 3, COST, false);
      if (!a || !b || !c) continue;
      rs1.push(a.r);
      rs2.push(b.r);
      rs3.push(c.r);
    }
    const pack = (xs: number[]) => Float64Array.from(xs);
    pools.set(date, { r1: pack(rs1), r2: pack(rs2), r3: pack(rs3), n: rs1.length });
  }

  function drawMeans(datesOf: (row: Tagged) => boolean, pick: (pool: Pool) => Float64Array): number[] {
    const counts = new Map<string, number>();
    for (const row of tagged) {
      if (!datesOf(row)) continue;
      counts.set(row.date, (counts.get(row.date) ?? 0) + 1);
    }
    const jobs = [...counts.entries()];
    const out: number[] = [];
    for (let draw = 0; draw < 1000; draw += 1) {
      let sum = 0;
      let n = 0;
      for (const [date, count] of jobs) {
        const pool = pools.get(date);
        const series = pool ? pick(pool) : null;
        if (!series || series.length === 0) continue;
        for (let k = 0; k < count; k += 1) {
          sum += series[Math.floor(rng() * series.length)];
          n += 1;
        }
      }
      if (n) out.push(sum / n);
    }
    out.sort((a, b) => a - b);
    return out;
  }
  const nullAll = drawMeans(() => true, (pool) => pool.r1);
  const nullOut = drawMeans((row) => row.sample === "out", (pool) => pool.r1);
  const null2 = drawMeans(() => true, (pool) => pool.r2);
  const null3 = drawMeans(() => true, (pool) => pool.r3);
  const nullLine = (label: string, xs: number[]) => {
    const p = percentiles(xs);
    return `| ${label} | ${xs.length} | ${fmt(p.p05)} | ${fmt(p.p25)} | ${fmt(p.p50)} | ${fmt(p.p75)} | ${fmt(p.p95)} | ${fmt(p.avg)} | ${fmt(p.sharePositive * 100)}% |`;
  };
  const scannerTp = replays.map((row) => row.exits["tp1|net"]).filter((n): n is number => n != null);
  const scannerMean = mean(scannerTp);
  const pctOf = (xs: number[], value: number | null) => {
    if (value == null || xs.length === 0) return "—";
    const below = xs.filter((n) => n <= value).length;
    return `${fmt((below / xs.length) * 100, 1)}%`;
  };
  sections.push("### Random null, 1,000 draws", "");
  sections.push("Each draw keeps the scanner's signal dates and the same count of names on each date. The name is random among symbols that traded that day. Entry is that day's close. The stop is the median scanner risk under the close. Management starts the next session, so the entry bar cannot hit the stop or the target. One draw's number is the mean R of that whole matched sample. The table is the distribution of those 1,000 means.", "");
  sections.push(table(
    ["Null", "Draws", "p05", "p25", "p50", "p75", "p95", "Mean of means", "Draws above 0"],
    [
      nullLine("1R, all signal dates", nullAll),
      nullLine("1R, out-of-sample dates", nullOut),
      nullLine("2R, all signal dates", null2),
      nullLine("3R, all signal dates", null3),
    ],
  ), "");
  sections.push(`Scanner TP1 net mean on the replayed fills is ${fmt(scannerMean)}R (N ${scannerTp.length}). It sits at the ${pctOf(nullAll, scannerMean)} percentile of the 1R null (share of draws at or below it). Matched N per draw equals the de-duplicated signal count on those dates, not the fill count: a close entry always fills. Baseline 2's fill mean is the fair comparison for the published book; this null is the fair comparison for "was the calendar special".`, "");

  function simpleBook(kind: "breakout" | "ema50", targetR: number, cost: number): { date: string; r: number }[] {
    const out: { date: string; r: number }[] = [];
    for (const [symbol, bars] of adjBy) {
      const ema50 = kind === "ema50" ? ema(bars.map((bar) => bar.close), 50) : null;
      let busy = -1;
      for (let i = 250; i < bars.length; i += 1) {
        if (bars[i].time > SESSION) break;
        if (!strideDates.has(bars[i].time) || i <= busy) continue;
        let fillPx = 0;
        if (kind === "breakout") {
          const entry = bars[i - 1].high;
          if (!(bars[i].high >= entry)) continue;
          fillPx = Math.max(entry, bars[i].open);
        } else {
          const line = ema50?.[i] ?? null;
          if (line == null || !(bars[i].close > line)) continue;
          fillPx = bars[i].close;
        }
        const sim = fixedExit(bars, i, fillPx, riskPct, targetR, cost, kind === "breakout");
        if (!sim) continue;
        out.push({ date: bars[i].time, r: sim.r });
        busy = sim.exitIndex;
      }
    }
    return out;
  }
  const simpleLines: string[] = [];
  for (const kind of ["breakout", "ema50"] as const) {
    for (const targetR of [1, tp1R]) {
      for (const cost of [0, COST]) {
        const xs = simpleBook(kind, targetR, cost);
        const [lo, hi, dates] = clusterCi(xs, rng);
        const label = `${kind === "breakout" ? "Yesterday high" : "Close above EMA50"}, ${fmt(targetR, 2)}R, ${cost === 0 ? "gross" : "net"}`;
        simpleLines.push(`| ${label} | ${xs.length} | ${dates} | ${fmt((xs.filter((row) => row.r > 0).length / Math.max(1, xs.length)) * 100)}% | ${fmt(mean(xs.map((row) => row.r)))} | ${ciText(lo, hi)} |`);
      }
    }
  }
  sections.push("### Baseline 3, no score", "");
  sections.push("Same stride as the walk-forward (every 5th benchmark session, from bar 250). One position per name until that trade's exit. Yesterday-high is a buy-stop at the prior high, filled the same day at max(prior high, open), and the fill bar can stop the trade. Close above EMA50 buys the close; the fill bar is not allowed to hit the stop or the target. Both then use the median scanner risk and a 15-session time stop. Deduped. This is not a portfolio of 5.", "");
  sections.push(table(["Rule", "Fills", "Dates", "Win", "Mean R", "95% CI"], simpleLines), "");

  const qReplay = (label: string, rows: Replay[]) => sliceMean(label, rows, (row) => row.exits["tp1|net"] ?? null);
  sections.push("### Replay TP1 net with the quarantine window", "");
  sections.push("Unlike section A, this pass re-scored the signal on bars that include the SYS 2022 factor. The window here is still the literal 7.5% raw gap, not the live 10% or Re 1 rule.", "");
  sections.push(table(
    ["Book", "N", "Dates", "Mean R", "95% CI"],
    [
      qReplay("Replay TP1 net, quarantine off", replays),
      qReplay("Replay TP1 net, quarantine on", replays.filter((row) => !row.quarantine)),
      qReplay("Dropped by the window", replays.filter((row) => row.quarantine)),
    ],
  ), "");

  sections.push("## What was not changed", "");
  sections.push("V1 is still the default. V2 weights are the production weights. Settings were not edited. No rank-based grade was switched on. A result is allowed to change a weight only when its out-of-sample 95% interval lies entirely above zero and the independent count is at least 300. The independent count in these tables is the number of dates, not the number of fills.", "");

  await writeFile(`${OUT}/research.md`, sections.join("\n"));
  await writeFile(`${OUT}/gap-triage.csv`, gapCsv(gaps));
  console.error(`research written, replays ${replays.length}, gaps ${gaps.length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
