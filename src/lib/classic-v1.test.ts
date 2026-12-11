import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Bar } from "./bars.ts";
import { evaluateSymbol as evaluateOriginal } from "./scan.original.ts";
import { evaluateSymbol as evaluateClassic } from "./scan.ts";
import { DEFAULT_SETTINGS } from "./settings.ts";

function weekdays(end: string, count: number): string[] {
  const [y, m, d] = end.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
  const out: string[] = [];
  while (out.length < count) {
    const dow = dt.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(dt.toISOString().slice(0, 10));
    dt.setUTCDate(dt.getUTCDate() - 1);
  }
  return out.reverse();
}

function accel(seed: number): Bar[] {
  return weekdays("2024-11-29", 500).map((time, i) => {
    const close = 20 * Math.pow(1.008 + seed * 0.0003, i);
    return { time, open: close * 0.99, high: close * 1.02, low: close * 0.98, close, volume: 150_000 };
  });
}

/** V2 score, grade and blockers captured before the classic-V1 split, same 20 series. */
const V2_BEFORE = [
  { scoreV2: 0, gradeV2: "D", blockers: ["No weekly bias"] },
  { scoreV2: 0, gradeV2: "D", blockers: ["No weekly bias"] },
  { scoreV2: 0, gradeV2: "D", blockers: ["No weekly bias"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "TP2 under 2R", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "TP2 under 2R", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "TP2 under 2R", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "TP2 under 2R", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "TP2 under 2R", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "TP2 under 2R", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "TP2 under 2R", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "RSI 70 or higher"] },
  { scoreV2: 44, gradeV2: "D", blockers: ["Stop wider than one circuit", "RSI 70 or higher"] },
] as const;

describe("old baseline only: classic V1 against commit 2b60910, not scan.original.ts", () => {
  it("matches the pre-Phase-1 commit on score, grade, bias and volume for 20 same-shape accel series", () => {
    // This is the old 2b60910 baseline, not the original zip. Every name on this series was LONG, score 50, grade C, volMultiple 1.
    assert.equal(V2_BEFORE.length, 20);
    for (let s = 0; s < 20; s += 1) {
      const row = evaluateClassic({ symbol: `A${s}`, name: `A${s}`, sector: "Banks" }, accel(s), DEFAULT_SETTINGS, "2024-11-29").row;
      assert.ok(row);
      assert.equal(row.bias, "LONG");
      assert.equal(row.score, 50);
      assert.equal(row.grade, "C");
      assert.equal(row.volMultiple, 1);
      const adx = row.parts.find((part) => part.id === "adx");
      assert.ok(adx);
      assert.equal(adx.label, "ADX at least 20");
      assert.equal(adx.points, 5);
      assert.equal(adx.label.includes("DI"), false);
    }
  });

  it("keeps V2 score, grade and blockers bit-for-bit on those 20 symbols", () => {
    for (let s = 0; s < 20; s += 1) {
      const row = evaluateClassic({ symbol: `A${s}`, name: `A${s}`, sector: "Banks" }, accel(s), DEFAULT_SETTINGS, "2024-11-29").row;
      assert.ok(row);
      assert.equal(row.scoreV2, V2_BEFORE[s].scoreV2);
      assert.equal(row.gradeV2, V2_BEFORE[s].gradeV2);
      assert.deepEqual(row.blockers, [...V2_BEFORE[s].blockers]);
    }
  });
});

const BARS = 320;
const SESSION = "2024-11-29";
const SECTORS = ["Banks", "Cement", "Textile", "Oil & Gas", "Tech"];

function walk(seed: number, start: number, drift: number, amp: number): number[] {
  let state = seed >>> 0;
  let price = start;
  const out: number[] = [];
  for (let i = 0; i < BARS; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const unit = state / 4294967296;
    price = Math.max(8, price * (1 + drift + (unit * 2 - 1) * amp));
    out.push(Math.round(price * 100) / 100);
  }
  return out;
}

function ohlc(closes: number[], volumeAt: (index: number) => number): Bar[] {
  const times = weekdays(SESSION, closes.length);
  return times.map((time, i) => {
    const close = closes[i] ?? 0;
    const open = i === 0 ? close : (closes[i - 1] ?? close);
    return {
      time,
      open,
      high: Math.max(open, close) * 1.006,
      low: Math.min(open, close) * 0.994,
      close,
      volume: volumeAt(i),
    };
  });
}

/** Twenty different shapes. Not the identical accel series used for the 2b60910 baseline. */
function variedBooks(): { symbol: string; sector: string; bars: Bar[] }[] {
  const flat = () => 200_000;
  const last = (index: number) => (index > BARS - 4 ? 1_400_000 : 140_000);
  const specs: { symbol: string; closes: number[]; volumeAt: (index: number) => number }[] = [
    { symbol: "CLIMB", closes: walk(1, 40, 0.004, 0.004), volumeAt: flat },
    { symbol: "SLIDE", closes: walk(2, 120, -0.004, 0.004), volumeAt: flat },
    { symbol: "CHOP", closes: walk(3, 70, 0, 0.012), volumeAt: () => 180_000 },
    { symbol: "QUIET", closes: walk(4, 55, 0.0004, 0.001), volumeAt: () => 90_000 },
    { symbol: "WILD", closes: walk(5, 80, 0.001, 0.03), volumeAt: () => 400_000 },
    {
      symbol: "SPIKE",
      closes: walk(6, 60, 0.001, 0.008).map((close, i, all) => (i === all.length - 1 ? close * 1.08 : close)),
      volumeAt: last,
    },
    {
      symbol: "DUMP",
      closes: walk(7, 90, -0.002, 0.008).map((close, i, all) => (i === all.length - 1 ? close * 0.92 : close)),
      volumeAt: last,
    },
    {
      symbol: "BASE",
      closes: walk(8, 48, 0, 0.003).map((close, i) => (i < 280 ? close : close * (1 + (i - 280) * 0.012))),
      volumeAt: (i) => (i < 280 ? 100_000 : 900_000),
    },
    {
      symbol: "PULL",
      closes: walk(9, 35, 0.005, 0.003).map((close, i) => (i < 300 ? close : close * (1 - (i - 299) * 0.015))),
      volumeAt: () => 220_000,
    },
    {
      symbol: "BOUNCE",
      closes: walk(10, 100, -0.003, 0.003).map((close, i) => (i < 300 ? close : close * (1 + (i - 299) * 0.02))),
      volumeAt: () => 260_000,
    },
    { symbol: "STAIRU", closes: Array.from({ length: BARS }, (_, i) => 30 + Math.floor(i / 15) * 2.2), volumeAt: flat },
    { symbol: "STAIRD", closes: Array.from({ length: BARS }, (_, i) => 180 - Math.floor(i / 15) * 2.2), volumeAt: flat },
    { symbol: "WAVE", closes: Array.from({ length: BARS }, (_, i) => 75 + Math.sin(i / 6) * 8 + i * 0.08), volumeAt: () => 190_000 },
    { symbol: "WAVEDN", closes: Array.from({ length: BARS }, (_, i) => 160 + Math.sin(i / 9) * 14 - i * 0.12), volumeAt: () => 190_000 },
    { symbol: "DRY", closes: walk(11, 65, 0.003, 0.006), volumeAt: (i) => (i < 300 ? 40_000 : 1_200_000) },
    { symbol: "THIN", closes: walk(12, 25, 0.001, 0.01), volumeAt: () => 15_000 },
    { symbol: "HEAVY", closes: walk(13, 200, -0.001, 0.015), volumeAt: () => 2_000_000 },
    {
      symbol: "GAP",
      closes: walk(14, 50, 0.003, 0.005).map((close, i) => (i > 0 && i % 30 === 0 ? close * 1.05 : close)),
      volumeAt: () => 210_000,
    },
    { symbol: "SAW", closes: Array.from({ length: BARS }, (_, i) => 40 + ((i % 20) - 10) * 0.6 + i * 0.15), volumeAt: (i) => 100_000 + (i % 20) * 20_000 },
    {
      symbol: "LATE",
      closes: walk(15, 42, 0.0002, 0.004).map((close, i) => (i < 290 ? close : close * Math.pow(1.012, i - 290))),
      volumeAt: (i) => (i < 290 ? 80_000 : 1_500_000),
    },
  ];
  return specs.map((spec, index) => ({
    symbol: spec.symbol,
    sector: SECTORS[index % SECTORS.length] ?? "Banks",
    bars: ohlc(spec.closes, spec.volumeAt),
  }));
}

describe("classic V1 against scan.original.ts", () => {
  it("matches score, grade, bias, entry, stop, targets, setup and circuit risk on 20 different books", () => {
    const books = variedBooks();
    const benchmark = ohlc(walk(99, 1000, 0.001, 0.004), () => 1_000_000);
    const kmi = new Set(["CLIMB", "HEAVY", "LATE"]);
    assert.equal(books.length, 20);
    assert.equal(new Set(books.map((book) => book.symbol)).size, 20);

    const seen = new Set<string>();
    for (const book of books) {
      const meta = { symbol: book.symbol, name: book.symbol, sector: book.sector };
      const original = evaluateOriginal(meta, book.bars, DEFAULT_SETTINGS, SESSION, benchmark, kmi);
      const classic = evaluateClassic(meta, book.bars, DEFAULT_SETTINGS, SESSION, benchmark, kmi);
      assert.equal(original.skip, null, book.symbol);
      assert.equal(classic.skip, null, book.symbol);
      assert.ok(original.row);
      assert.ok(classic.row);
      const left = {
        score: original.row.score,
        grade: original.row.grade,
        bias: original.row.bias,
        entry: original.row.entry,
        stop: original.row.stop,
        tp1: original.row.tp1,
        tp2: original.row.tp2,
        tp3: original.row.tp3,
        setup: original.row.setup,
        circuitRisk: original.row.circuitRisk,
      };
      const right = {
        score: classic.row.score,
        grade: classic.row.grade,
        bias: classic.row.bias,
        entry: classic.row.entry,
        stop: classic.row.stop,
        tp1: classic.row.tp1,
        tp2: classic.row.tp2,
        tp3: classic.row.tp3,
        setup: classic.row.setup,
        circuitRisk: classic.row.circuitRisk,
      };
      assert.deepEqual(right, left, book.symbol);
      seen.add(`${left.bias}|${left.score}|${left.grade}|${left.setup}|${left.entry}|${left.circuitRisk}`);
    }
    assert.ok(seen.size >= 4, `fixture collapsed to ${seen.size} outcomes`);
  });
});
