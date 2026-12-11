/**
 * Clarification only. Does not change V1, V2 weights, grades, or Settings.
 *
 *   node --experimental-strip-types scripts/research-round3.ts
 *
 * Recomputes the round-2 gap between the fill-weighted "other names" mean and
 * the slot-weighted random median, on one order. Also writes the unconditional
 * (unfilled = 0R) comparison, a block bootstrap beside the day bootstrap, and
 * a cost grid. None of these numbers is a license to retune.
 */
import { readFile, writeFile } from "node:fs/promises";
import { exDatesFor } from "../src/lib/adjust.ts";
import { adjustBars } from "../src/lib/adjust.ts";
import type { Bar } from "../src/lib/bars.ts";
import { atr, evaluateSymbol, WEEKLY_SLOPE_ATR, type ScanRow } from "../src/lib/scan.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";

const OUT = ".backtest";
const SESSION = "2026-11-24";
const CIRCUIT = 0.075;
const COST = 0.005;
const BOOT = 800;
const DRAWS = 1000;

type Sim = { filled: boolean; r: number | null; exitTime: string; fillTime: string; windowEnd: string };
type Tagged = { date: string; symbol: string; sector: string; regime: string; sample: "in" | "out"; sim: Sim };
type Cell = {
  r2: number | null;
  r3: number | null;
  costU: number;
  ret5: number | null;
  ret10: number | null;
  ret15: number | null;
  eligible: boolean;
};
type Book = { date: string; r: number };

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

function clusterMean(values: { key: string; r: number }[], rng: () => number, draws: number): [number | null, number | null, number] {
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
  return [quantile(means, 0.025), quantile(means, 0.975), keys.length];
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

function play(bars: Bar[], fill: number, fillPx: number, stop: number, risk: number, target: number): number | null {
  if (!(risk > 0)) return null;
  const last = Math.min(bars.length - 1, fill + 15);
  if (fillPx >= target) return 0;
  let exitPx = bars[last].close;
  for (let i = fill; i <= last; i += 1) {
    const bar = bars[i];
    const gapStop = bar.open <= stop;
    if (gapStop || bar.low <= stop) {
      exitPx = gapStop ? Math.min(stop, bar.open) : stop;
      break;
    }
    if (bar.high >= target) {
      exitPx = target;
      break;
    }
  }
  return (exitPx - fillPx) / risk;
}

function band(sorted: number[], p: number): number {
  return quantile(sorted, p);
}

async function main() {
  const t0 = Date.now();
  const rngCI = mulberry32(20261126);
  const cache = JSON.parse(await readFile(`${OUT}/bars-${SESSION}.json`, "utf8")) as {
    bench: Bar[];
    names: { symbol: string; name: string; sector: string; bars: Bar[] }[];
  };
  const bench = sliceTo(cache.bench, SESSION);
  const benchAt = new Map(bench.map((bar, index) => [bar.time, index]));
  const adjBy = new Map<string, Bar[]>();
  for (const item of cache.names) {
    if (item.bars.length < 250) continue;
    const raw = sliceTo(item.bars, SESSION);
    if (raw.length < 250) continue;
    adjBy.set(item.symbol, adjustBars(raw, item.symbol));
  }
  const tagged: Tagged[] = [];
  for (const file of ["shard-0.json", "shard-1.json"]) {
    const payload = JSON.parse(await readFile(`${OUT}/${file}`, "utf8")) as Record<string, Tagged[]>;
    tagged.push(...(payload[String(WEEKLY_SLOPE_ATR)] ?? []));
  }
  const plans = dedup(tagged).filter((row) => adjBy.has(row.symbol));
  const signalDates = [...new Set(plans.map((row) => row.date))].sort();
  const signalSet = new Map<string, Set<string>>();
  for (const row of plans) {
    const set = signalSet.get(row.date) ?? new Set<string>();
    set.add(row.symbol);
    signalSet.set(row.date, set);
  }
  console.error(`signals ${plans.length} dates ${signalDates.length} names ${adjBy.size} ${(Date.now() - t0) / 1000}s`);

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

  const pool = new Map<string, Map<string, Cell>>();
  let built = 0;
  for (const [symbol, bars] of adjBy) {
    built += 1;
    if (built % 100 === 0) console.error(`pool ${built}/${adjBy.size} ${(Date.now() - t0) / 1000}s`);
    const atrs = atr(bars, 14);
    const at = new Map(bars.map((bar, index) => [bar.time, index]));
    for (const date of signalDates) {
      const i = at.get(date);
      if (i == null || i < 10) continue;
      const atrNow = atrs[i];
      let swing = Infinity;
      for (let k = i - 9; k <= i; k += 1) swing = Math.min(swing, bars[k].low);
      const entry = bars[i - 1].high + 0.01;
      let r2: number | null = null;
      let r3: number | null = null;
      let costU = 0;
      let eligible = false;
      if (atrNow != null && atrNow > 0 && entry > 0 && swing < entry) {
        const struct = entry - (swing - 0.5 * atrNow);
        const risk = Math.min(struct, 3 * atrNow);
        if (risk > 0 && risk / entry <= CIRCUIT) {
          eligible = true;
          const fill = findFill(symbol, bars, i, entry);
          if (fill) {
            const stop = entry - risk;
            const g2 = play(bars, fill.index, fill.px, stop, risk, entry + 2 * risk);
            const g3 = play(bars, fill.index, fill.px, stop, risk, entry + 3 * risk);
            if (g2 != null && g3 != null) {
              r2 = g2;
              r3 = g3;
              costU = fill.px / risk;
            }
          }
        }
      }
      const day = pool.get(date) ?? new Map<string, Cell>();
      day.set(symbol, { r2, r3, costU, ret5: fwd(bars, i, 5), ret10: fwd(bars, i, 10), ret15: fwd(bars, i, 15), eligible });
      pool.set(date, day);
    }
  }
  console.error(`pool ready ${(Date.now() - t0) / 1000}s`);

  const daySymbols = new Map<string, string[]>();
  const otherSymbols = new Map<string, string[]>();
  for (const date of signalDates) {
    const day = pool.get(date);
    const chosen = signalSet.get(date) ?? new Set<string>();
    if (!day) continue;
    const all: string[] = [];
    const others: string[] = [];
    for (const symbol of day.keys()) {
      all.push(symbol);
      if (!chosen.has(symbol)) others.push(symbol);
    }
    daySymbols.set(date, all);
    otherSymbols.set(date, others);
  }

  function counts(kind: "signalled" | "other") {
    let attempts = 0;
    let eligible = 0;
    let fills = 0;
    const dates = new Set<string>();
    for (const date of signalDates) {
      const day = pool.get(date);
      const chosen = signalSet.get(date);
      if (!day || !chosen) continue;
      for (const [symbol, cell] of day) {
        const isSig = chosen.has(symbol);
        if (kind === "signalled" ? !isSig : isSig) continue;
        attempts += 1;
        dates.add(date);
        if (cell.eligible) eligible += 1;
        if (cell.r2 != null) fills += 1;
      }
    }
    return { attempts, eligible, fills, dates: dates.size };
  }

  function collect(kind: "signalled" | "other", field: "r2" | "r3", cost: number, unconditional: boolean): Book[] {
    const out: Book[] = [];
    for (const date of signalDates) {
      const day = pool.get(date);
      const chosen = signalSet.get(date);
      if (!day || !chosen) continue;
      for (const [symbol, cell] of day) {
        const isSig = chosen.has(symbol);
        if (kind === "signalled" ? !isSig : isSig) continue;
        const gross = cell[field];
        if (!unconditional && gross == null) continue;
        const r = gross == null ? 0 : gross - cost * cell.costU;
        out.push({ date, r });
      }
    }
    return out;
  }

  function line(label: string, rows: Book[]): string {
    const [lo, hi, dates] = clusterMean(rows.map((row) => ({ key: row.date, r: row.r })), rngCI, BOOT);
    const wins = rows.filter((row) => row.r > 0).length;
    return `| ${label} | ${rows.length} | ${dates} | ${fmt(rows.length ? (wins / rows.length) * 100 : null, 1)}% | ${fmt(mean(rows.map((row) => row.r)))} | ${ciText(lo, hi)} |`;
  }

  const sig = counts("signalled");
  const oth = counts("other");
  const sections: string[] = [
    "# Round 3, clarification only",
    "",
    "V1 stays the default. V2 weights were not changed. Grades were not changed. Settings were not changed. Nothing below is a pass. A 95% interval is descriptive.",
    "",
    "This whole path is one bull cycle with two drawdowns (2020 and 2022), not several independent market lives.",
    "",
    "The order is the mechanical one from round 2, section 3. It is not the scanner's own entry. On each date of the deduped stride-5 long book (shard slope 0.02, through 2026-11-24): entry is the prior high plus one paisa; the stop distance is the tighter of the 10-session swing structure (swing low minus half an ATR) and 3 ATR; the order is skipped when that risk is wider than 7.5% of entry. Fill is the next three sessions, skipping a locked circuit print, at max(entry, open). The same bar's stop beats the target. A fill already through the target is 0R before cost, then the 15-session time stop. Net subtracts cost times fill divided by risk.",
    "",
    "## 1. Why −0.20 and −0.08 were not the same sample",
    "",
    "Round 2 printed two different estimators and gave them names that sounded like one population.",
    "",
    "Estimator F, the line called \"Other names, 2R net\". Every name that traded a signal date, was not itself a scanner signal that day, and filled. Each filled name-date has equal weight. A quiet day with many fills outweighs a day with few fills. The CI resamples dates and then pools those fills, so the interval is around this fill-weighted mean. It does not include the signalled names.",
    "",
    "Estimator S, the line called \"Random, 1,000 draws\". For each scanner signal (a slot), one name is drawn from every name that traded that day, including the signalled names. Slots whose draw did not fill are dropped. A day with many signals contributes many slots, whether or not that day produced many fills. The published −0.08 is the median of 1,000 such means, not the fill-weighted mean of the non-signalled names.",
    "",
    "So the two numbers differed in three ways at once: who is in the urn, which rows are kept, and what weighs a day.",
    "",
    `This rerun uses the same deduped signals: ${plans.length} slots, ${signalDates.length} dates. Names with at least 250 bars: ${adjBy.size}.`,
    "",
  ];

  sections.push("### Who is counted", "");
  sections.push(table(
    ["Population", "Attempts", "Eligible orders", "Fills", "Fill rate", "Dates"],
    [
      `| Signalled | ${sig.attempts} | ${sig.eligible} | ${sig.fills} | ${fmt(sig.attempts ? (sig.fills / sig.attempts) * 100 : null, 1)}% | ${sig.dates} |`,
      `| Other names | ${oth.attempts} | ${oth.eligible} | ${oth.fills} | ${fmt(oth.attempts ? (oth.fills / oth.attempts) * 100 : null, 1)}% | ${oth.dates} |`,
    ],
  ), "");
  sections.push("An attempt is a name with a bar that day and at least 10 earlier bars. Eligible means the 7.5% risk gate passed, so a buy-stop was actually working. A fill is an eligible order that traded through the stop within three sessions. Fill rate is fills divided by attempts, the same ratio as round 2. Skipped wide stops are attempts and are not fills.", "");

  sections.push("### Estimator F, fill-weighted, each side alone", "");
  sections.push("Same formula on both populations. Non-signalled only on the other-names row. Cost is 0.5%. This is the rerun of the −0.20 line, next to the signalled line computed the same way.", "");
  sections.push(table(
    ["Book", "N", "Dates", "Win", "Mean R", "95% CI, date cluster"],
    [
      line("Signalled, 2R net, fill-weighted", collect("signalled", "r2", COST, false)),
      line("Other names, 2R net, fill-weighted", collect("other", "r2", COST, false)),
      line("Signalled, 3R net, fill-weighted", collect("signalled", "r3", COST, false)),
      line("Other names, 3R net, fill-weighted", collect("other", "r3", COST, false)),
    ],
  ), "");

  function dateEqual(kind: "signalled" | "other", field: "r2" | "r3", cost: number): { mean: number | null; dates: number; byFill: number | null } {
    const daily: number[] = [];
    let weighted = 0;
    let weight = 0;
    for (const date of signalDates) {
      const day = pool.get(date);
      const chosen = signalSet.get(date);
      if (!day || !chosen) continue;
      const rs: number[] = [];
      for (const [symbol, cell] of day) {
        const isSig = chosen.has(symbol);
        if (kind === "signalled" ? !isSig : isSig) continue;
        const gross = cell[field];
        if (gross == null) continue;
        rs.push(gross - cost * cell.costU);
      }
      if (rs.length === 0) continue;
      const m = mean(rs) as number;
      daily.push(m);
      weighted += m * rs.length;
      weight += rs.length;
    }
    return { mean: mean(daily), dates: daily.length, byFill: weight ? weighted / weight : null };
  }

  function exactSlot(urn: "mixed" | "other", field: "r2" | "r3", cost: number, mode: "fill" | "zero"): { mean: number | null; slots: number; fillRate: number | null } {
    let num = 0;
    let den = 0;
    let slots = 0;
    let fillMass = 0;
    for (const plan of plans) {
      const symbols = (urn === "mixed" ? daySymbols : otherSymbols).get(plan.date);
      const day = pool.get(plan.date);
      if (!symbols || !day || symbols.length === 0) continue;
      slots += 1;
      let sumR = 0;
      let fills = 0;
      for (const symbol of symbols) {
        const cell = day.get(symbol);
        if (!cell) continue;
        const gross = cell[field];
        if (gross == null) continue;
        sumR += gross - cost * cell.costU;
        fills += 1;
      }
      const n = symbols.length;
      if (mode === "fill") {
        num += sumR / n;
        den += fills / n;
      } else {
        num += sumR / n;
        den += 1;
      }
      fillMass += fills / n;
    }
    return { mean: den ? num / den : null, slots, fillRate: slots ? fillMass / slots : null };
  }

  const slotRng = mulberry32(20261125);
  function drawDist(urn: "mixed" | "other", field: "r2" | "r3", cost: number, mode: "fill" | "zero"): { means: number[]; fillRates: number[] } {
    const means: number[] = [];
    const fillRates: number[] = [];
    for (let draw = 0; draw < DRAWS; draw += 1) {
      let s = 0;
      let n = 0;
      let fills = 0;
      let attempts = 0;
      for (const plan of plans) {
        const symbols = (urn === "mixed" ? daySymbols : otherSymbols).get(plan.date);
        const day = pool.get(plan.date);
        if (!symbols || !day || symbols.length === 0) continue;
        const cell = day.get(symbols[Math.floor(slotRng() * symbols.length)]);
        attempts += 1;
        if (!cell) continue;
        const gross = cell[field];
        if (mode === "fill") {
          if (gross == null) continue;
          s += gross - cost * cell.costU;
          n += 1;
          fills += 1;
        } else {
          s += gross == null ? 0 : gross - cost * cell.costU;
          n += 1;
          if (gross != null) fills += 1;
        }
      }
      if (n) means.push(s / n);
      if (attempts) fillRates.push(fills / attempts);
    }
    means.sort((a, b) => a - b);
    fillRates.sort((a, b) => a - b);
    return { means, fillRates };
  }

  const drawMixed = drawDist("mixed", "r2", COST, "fill");
  const drawOther = drawDist("other", "r2", COST, "fill");
  const drawMixedZero = drawDist("mixed", "r2", COST, "zero");
  const drawOtherZero = drawDist("other", "r2", COST, "zero");
  const exactMixed = exactSlot("mixed", "r2", COST, "fill");
  const exactOther = exactSlot("other", "r2", COST, "fill");
  const exactMixedZero = exactSlot("mixed", "r2", COST, "zero");
  const exactOtherZero = exactSlot("other", "r2", COST, "zero");
  const dateOther = dateEqual("other", "r2", COST);
  const dateSig = dateEqual("signalled", "r2", COST);
  const sigFillMean = mean(collect("signalled", "r2", COST, false).map((row) => row.r));
  const belowMixed = sigFillMean == null ? 0 : drawMixed.means.filter((value) => value <= sigFillMean).length;
  const belowOther = sigFillMean == null ? 0 : drawOther.means.filter((value) => value <= sigFillMean).length;

  sections.push("### Estimator S, one draw per scanner signal", "");
  sections.push(`1,000 draws, seed 20261125, cost 0.5%, target 2R. A slot with no fill is dropped in the fill-conditional rows and counted as 0R in the unconditional rows. Mixed urn is every name that traded that day, which is what round 2 drew. Other urn drops the signalled names first, so the random design matches the other-names population. Slots: ${plans.length}.`, "");
  sections.push(table(
    ["Draw", "Draws", "p05", "p50", "p95", "Share of draws above 0", "Fill rate p50"],
    [
      `| Mixed urn, fill-conditional (the old random) | ${drawMixed.means.length} | ${fmt(band(drawMixed.means, 0.05))} | ${fmt(band(drawMixed.means, 0.5))} | ${fmt(band(drawMixed.means, 0.95))} | ${fmt((drawMixed.means.filter((v) => v > 0).length / drawMixed.means.length) * 100, 1)}% | ${fmt(band(drawMixed.fillRates, 0.5) * 100, 1)}% |`,
      `| Other urn only, fill-conditional | ${drawOther.means.length} | ${fmt(band(drawOther.means, 0.05))} | ${fmt(band(drawOther.means, 0.5))} | ${fmt(band(drawOther.means, 0.95))} | ${fmt((drawOther.means.filter((v) => v > 0).length / drawOther.means.length) * 100, 1)}% | ${fmt(band(drawOther.fillRates, 0.5) * 100, 1)}% |`,
      `| Mixed urn, unfilled = 0R | ${drawMixedZero.means.length} | ${fmt(band(drawMixedZero.means, 0.05))} | ${fmt(band(drawMixedZero.means, 0.5))} | ${fmt(band(drawMixedZero.means, 0.95))} | ${fmt((drawMixedZero.means.filter((v) => v > 0).length / drawMixedZero.means.length) * 100, 1)}% | ${fmt(band(drawMixedZero.fillRates, 0.5) * 100, 1)}% |`,
      `| Other urn only, unfilled = 0R | ${drawOtherZero.means.length} | ${fmt(band(drawOtherZero.means, 0.05))} | ${fmt(band(drawOtherZero.means, 0.5))} | ${fmt(band(drawOtherZero.means, 0.95))} | ${fmt((drawOtherZero.means.filter((v) => v > 0).length / drawOtherZero.means.length) * 100, 1)}% | ${fmt(band(drawOtherZero.fillRates, 0.5) * 100, 1)}% |`,
    ],
  ), "");
  sections.push(`The fill-weighted signalled 2R net mean is ${fmt(sigFillMean)}. It sits at the ${fmt((belowMixed / drawMixed.means.length) * 100, 1)} percentile of the mixed-urn draws and the ${fmt((belowOther / drawOther.means.length) * 100, 1)} percentile of the other-urn draws (share of draws at or below it).`, "");
  sections.push("The draw median is not a second measurement of estimator F. With thousands of fills the draw mean barely moves, which is why p05 and p95 are tight, and why that tight band can sit far from the fill-weighted mean.", "");

  sections.push("### Same populations, the limit of the draws, no Monte Carlo noise", "");
  sections.push("For each slot the urn is averaged exactly. Fill-conditional limit is the sum of (fill probability times the mean R of fills) divided by the sum of fill probabilities. That is the number the draw median estimates. Unconditional limit gives every slot's drawn name a 0 when it does not fill.", "");
  sections.push(table(
    ["Limit", "Slots", "Implied fill rate", "Mean R"],
    [
      `| Mixed urn, fill-conditional | ${exactMixed.slots} | ${fmt((exactMixed.fillRate ?? 0) * 100, 1)}% | ${fmt(exactMixed.mean)} |`,
      `| Other urn, fill-conditional | ${exactOther.slots} | ${fmt((exactOther.fillRate ?? 0) * 100, 1)}% | ${fmt(exactOther.mean)} |`,
      `| Mixed urn, unfilled = 0R | ${exactMixedZero.slots} | ${fmt((exactMixedZero.fillRate ?? 0) * 100, 1)}% | ${fmt(exactMixedZero.mean)} |`,
      `| Other urn, unfilled = 0R | ${exactOtherZero.slots} | ${fmt((exactOtherZero.fillRate ?? 0) * 100, 1)}% | ${fmt(exactOtherZero.mean)} |`,
    ],
  ), "");
  sections.push(`Date-equal means, one number per day then each day equal, 2R net at 0.5%: signalled ${fmt(dateSig.mean)} over ${dateSig.dates} dates; other names ${fmt(dateOther.mean)} over ${dateOther.dates} dates. The fill-weighted other-names mean is ${fmt(dateOther.byFill)}, which matches estimator F because weighting each day's mean by that day's fill count is the fill-weighted mean. The gap from that number to the other-urn slot limit is the weighting, not a different set of trades. The further gap from the other-urn slot limit to the mixed-urn slot limit is the urn: mixed draws still contain the signalled names.`, "");

  sections.push("## 2. Unconditional, unfilled counted as 0R", "");
  sections.push("Fill-conditional means describe only the names that got a fill. Signalled names fill less often, because the breakout often already happened and the next three sessions do not revisit the prior high. Counting a miss as 0R puts that difference into the mean. Skipped wide stops are misses too: they are attempts in the table above. Each attempt has equal weight. The CI resamples dates and pools the attempts, zeros included.", "");
  sections.push(table(
    ["Book", "N", "Dates", "Win", "Mean R", "95% CI, date cluster"],
    [
      line("Signalled, 2R net, unfilled = 0", collect("signalled", "r2", COST, true)),
      line("Other names, 2R net, unfilled = 0", collect("other", "r2", COST, true)),
      line("Signalled, 3R net, unfilled = 0", collect("signalled", "r3", COST, true)),
      line("Other names, 3R net, unfilled = 0", collect("other", "r3", COST, true)),
    ],
  ), "");
  sections.push("Win rate here counts a 0R miss as not a win, so it is not the win rate of fills. The slot-weighted unconditional draws are in the previous table. A positive or negative unconditional mean is still one bull cycle, and it is not a weight change.", "");

  sections.push("## 3. Forward return, day bootstrap beside a block bootstrap", "");
  sections.push("Five, ten and fifteen benchmark sessions after the signal date. Stock-pooled gives every name-date equal weight, so a crowded signal day pulls the mean. Date-equal first averages the names that day, then averages days. Excess versus the universe and versus KSE-100 is date-equal: one number per day. Round 2's positive stock-pooled percent and its negative date-equal excess can both be true. They are not an edge.", "");
  sections.push("The day-cluster CI resamples dates as if a 15-session window on Monday were independent of the window on Tuesday. The block CI does not. Block length is the smallest run of consecutive signal dates whose median calendar span is at least the horizon. Moving blocks, no wrap from 2026 back to 2018. The point estimate is the same number in both intervals.", "");

  function blockLength(sessions: number[], horizon: number): { b: number; span: number } {
    const n = sessions.length;
    if (n === 0) return { b: 0, span: 0 };
    for (let size = 1; size <= n; size += 1) {
      const spans: number[] = [];
      const step = Math.max(1, Math.floor(Math.max(1, n - size) / 500));
      for (let i = 0; i + size - 1 < n; i += step) spans.push(sessions[i + size - 1] - sessions[i]);
      if (spans.length === 0) spans.push(sessions[n - 1] - sessions[0]);
      spans.sort((a, b) => a - b);
      const span = spans[Math.floor((spans.length - 1) / 2)] ?? 0;
      if (span >= horizon || size === n) return { b: size, span };
    }
    return { b: n, span: sessions[n - 1] - sessions[0] };
  }

  function blockCI(days: { session: number; values: number[] }[], horizon: number, rng: () => number): { lo: number | null; hi: number | null; b: number; span: number } {
    const ordered = [...days].sort((a, b) => a.session - b.session);
    const n = ordered.length;
    const info = blockLength(ordered.map((day) => day.session), horizon);
    if (n === 0) return { lo: null, hi: null, b: 0, span: 0 };
    const sums = ordered.map((day) => day.values.reduce((s, v) => s + v, 0));
    const counts = ordered.map((day) => day.values.length);
    const b = Math.max(1, info.b);
    const starts = Math.max(1, n - b + 1);
    const blocks = Math.max(1, Math.ceil(n / b));
    const means: number[] = [];
    for (let draw = 0; draw < BOOT; draw += 1) {
      let s = 0;
      let c = 0;
      for (let j = 0; j < blocks; j += 1) {
        const start = Math.floor(rng() * starts);
        const end = Math.min(n, start + b);
        for (let t = start; t < end; t += 1) {
          s += sums[t];
          c += counts[t];
        }
      }
      if (c) means.push(s / c);
    }
    means.sort((a, b2) => a - b2);
    return { lo: quantile(means, 0.025), hi: quantile(means, 0.975), b, span: info.span };
  }

  const fwdLines: string[] = [];
  const blockNotes: string[] = [];
  for (const h of [5, 10, 15] as const) {
    const field = h === 5 ? "ret5" : h === 10 ? "ret10" : "ret15";
    const sigDays: { session: number; values: number[] }[] = [];
    const othDays: { session: number; values: number[] }[] = [];
    const excessU: { session: number; values: number[] }[] = [];
    const excessI: { session: number; values: number[] }[] = [];
    const idxDays: { session: number; values: number[] }[] = [];
    const dateSigDays: { session: number; values: number[] }[] = [];
    for (const date of signalDates) {
      const day = pool.get(date);
      const chosen = signalSet.get(date);
      const b0 = benchAt.get(date);
      if (!day || !chosen || b0 == null || b0 + h >= bench.length || !(bench[b0].close > 0)) continue;
      const idx = bench[b0 + h].close / bench[b0].close - 1;
      const all: number[] = [];
      const sigs: number[] = [];
      const others: number[] = [];
      for (const [symbol, cell] of day) {
        const ret = cell[field];
        if (ret == null) continue;
        all.push(ret);
        if (chosen.has(symbol)) sigs.push(ret);
        else others.push(ret);
      }
      if (sigs.length === 0 || all.length === 0) continue;
      const session = b0;
      sigDays.push({ session, values: sigs });
      othDays.push({ session, values: others });
      dateSigDays.push({ session, values: [mean(sigs) as number] });
      excessU.push({ session, values: [(mean(sigs) as number) - (mean(all) as number)] });
      excessI.push({ session, values: [(mean(sigs) as number) - idx] });
      idxDays.push({ session, values: [idx] });
    }
    const pack = (label: string, days: { session: number; values: number[] }[]) => {
      const flat: Book[] = [];
      for (const day of days) {
        const date = bench[day.session]?.time ?? String(day.session);
        for (const value of day.values) flat.push({ date, r: value });
      }
      const [lo, hi, dates] = clusterMean(flat.map((row) => ({ key: row.date, r: row.r })), rngCI, BOOT);
      const block = blockCI(days, h, rngCI);
      const point = mean(flat.map((row) => row.r));
      fwdLines.push(`| ${h} sessions, ${label} | ${flat.length} | ${dates} | ${fmt((point ?? 0) * 100)}% | ${ciText(lo == null ? null : lo * 100, hi == null ? null : hi * 100)} | ${ciText(block.lo == null ? null : block.lo * 100, block.hi == null ? null : block.hi * 100)} |`);
      return block;
    };
    const note = pack("signalled, stock-pooled", sigDays);
    pack("other names, stock-pooled", othDays);
    pack("signalled, date-equal", dateSigDays);
    pack("KSE-100", idxDays);
    pack("excess vs universe, date-equal", excessU);
    pack("excess vs KSE-100, date-equal", excessI);
    blockNotes.push(`${h} sessions: block is ${note.b} consecutive signal dates, median span ${note.span} benchmark sessions.`);
  }
  sections.push(table(["Horizon", "N", "Dates", "Mean", "Day-cluster 95% CI", "Block 95% CI"], fwdLines), "");
  sections.push(blockNotes.join(" "), "");
  sections.push("N is name-dates for a stock-pooled row and dates for a date-equal row. Means are percent, not R. A day-cluster interval that sits above zero while the block interval does not is the overlap, not a new result. Neither interval changes a weight.", "");

  sections.push("## 4. Cost sensitivity, no new target", "");
  sections.push("Gross is cost 0. Net subtracts 0.2%, 0.35%, or 0.5% of the fill, in R. The exit price does not depend on the cost, so the same fills are reused. A tighter stop makes the same fee a larger R. This is information. The 2R row is not replaced by whichever cost looks least bad.", "");

  const costLines: string[] = [];
  for (const field of ["r2", "r3"] as const) {
    const label = field === "r2" ? "2R" : "3R";
    for (const cost of [0, 0.002, 0.0035, 0.005]) {
      const rows = collect("signalled", field, cost, false);
      const [lo, hi, dates] = clusterMean(rows.map((row) => ({ key: row.date, r: row.r })), rngCI, BOOT);
      const wins = rows.filter((row) => row.r > 0).length;
      costLines.push(`| Mechanical signalled, ${label} | ${cost === 0 ? "0 gross" : `${(cost * 100).toFixed(2)}% net`} | ${rows.length} | ${dates} | ${fmt(rows.length ? (wins / rows.length) * 100 : null, 1)}% | ${fmt(mean(rows.map((row) => row.r)))} | ${ciText(lo, hi)} |`);
    }
  }
  sections.push("### Mechanical prior-high book, signalled names only", "");
  sections.push(table(["Book", "Cost", "Fills", "Dates", "Win", "Mean R", "95% CI"], costLines), "");
  sections.push("Same fills as estimator F for the signalled side. Not the scanner entry. Round 2 section 2 used the scanner's own entry and stop, then capped the risk at 3 ATR. That book is next, because its 3R gross interval was the only one in that section that sat above zero, and only before cost, on the full sample.", "");

  await writeFile(`${OUT}/research-round3.md`, sections.join("\n"));
  console.error(`mechanical written ${(Date.now() - t0) / 1000}s`);

  const scanner: { date: string; r2: number; r3: number; costU: number }[] = [];
  let attempted = 0;
  let skipped = 0;
  let seen = 0;
  const bySymbol = new Map<string, Tagged[]>();
  for (const row of plans) {
    const list = bySymbol.get(row.symbol) ?? [];
    list.push(row);
    bySymbol.set(row.symbol, list);
  }
  for (const [symbol, jobs] of bySymbol) {
    const bars = adjBy.get(symbol);
    if (!bars) continue;
    const atrs = atr(bars, 14);
    const at = new Map(bars.map((bar, index) => [bar.time, index]));
    for (const job of jobs) {
      seen += 1;
      if (seen % 4000 === 0) console.error(`scanner ${seen}/${plans.length} ${(Date.now() - t0) / 1000}s`);
      const signal = at.get(job.date);
      if (signal == null || signal < 1) continue;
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
      if (!row || row.bias !== "LONG" || row.entry == null || row.stop == null || !(row.entry > 0)) continue;
      const atrNow = atrs[signal];
      attempted += 1;
      if (atrNow == null || !(atrNow > 0)) {
        skipped += 1;
        continue;
      }
      const risk = Math.min(row.entry - row.stop, 3 * atrNow);
      if (!(risk > 0) || risk / row.entry > CIRCUIT) {
        skipped += 1;
        continue;
      }
      const fill = findFill(symbol, bars, signal, row.entry);
      if (!fill) continue;
      const g2 = play(bars, fill.index, fill.px, row.entry - risk, risk, row.entry + 2 * risk);
      const g3 = play(bars, fill.index, fill.px, row.entry - risk, risk, row.entry + 3 * risk);
      if (g2 == null || g3 == null) continue;
      scanner.push({ date: job.date, r2: g2, r3: g3, costU: fill.px / risk });
    }
  }
  const scanLines: string[] = [];
  for (const field of ["r2", "r3"] as const) {
    const label = field === "r2" ? "2R" : "3R";
    for (const cost of [0, 0.002, 0.0035, 0.005]) {
      const rows = scanner.map((row) => ({ date: row.date, r: row[field] - cost * row.costU }));
      const [lo, hi, dates] = clusterMean(rows.map((row) => ({ key: row.date, r: row.r })), rngCI, BOOT);
      const wins = rows.filter((row) => row.r > 0).length;
      scanLines.push(`| Scanner entry, cap 3 ATR, ${label} | ${cost === 0 ? "0 gross" : `${(cost * 100).toFixed(2)}% net`} | ${rows.length} | ${dates} | ${fmt(rows.length ? (wins / rows.length) * 100 : null, 1)}% | ${fmt(mean(rows.map((row) => row.r)))} | ${ciText(lo, hi)} |`);
    }
  }
  sections.push("### Scanner entries, the round-2 section 2 book", "");
  sections.push(`Orders evaluated ${attempted}. Skipped because the capped risk was still wider than 7.5%, or ATR was missing: ${skipped}. Fills ${scanner.length}. Same buy-stop and same 15-session exit as section 2. Not restricted to the actionable slice. Not one of the three frozen tests.`, "");
  sections.push(table(["Book", "Cost", "Fills", "Dates", "Win", "Mean R", "95% CI"], scanLines), "");
  sections.push("If a 3R gross interval is above zero and the 0.5% net interval contains zero, the gross line was the fee, not a second hypothesis. No cost in this table was chosen after seeing it. Weights, grades, and the V1 default stay where they were.", "");
  await writeFile(`${OUT}/research-round3.md`, sections.join("\n"));
  console.error(`wrote ${(Date.now() - t0) / 1000}s`);
}

void main();
