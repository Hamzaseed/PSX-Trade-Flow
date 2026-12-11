import type { Bar } from "./bars.ts";
import { rsi } from "./scan.ts";

const LEFT = 5;
const RIGHT = 5;
const LOOKBACK = 250;
const A_SCAN = 80;
const MIN_IMPULSE = 30;
const CD_RATIO = 1.2;
const STOP_ATR = 1.5;
const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const TARGETS = [0.618, 0.5, 0.382, 0.236, 0];

export type AbcdLevel = { name: string; price: number; hit: boolean };
export type AbcdPoint = { name: "A" | "B" | "C"; index: number; time: string; price: number };

export type AbcdRead = {
  symbol: string;
  name: string;
  asOf: string;
  price: number;
  changePct: number;
  valid: boolean;
  points: AbcdPoint[];
  /** Anchors the scan reached when the pattern is not confirmed. Not a setup. */
  watch: AbcdPoint[];
  bc: number | null;
  stop: number | null;
  dPrice: number | null;
  dBars: number | null;
  targets: AbcdLevel[];
  fibs: { ratio: number; price: number }[];
  upper: [number, number] | null;
  lower: [number, number] | null;
  state: string;
  reason: string;
  rsi: number | null;
  rsiMa: number | null;
  rsiLine: (number | null)[];
  rsiMaLine: (number | null)[];
  bars: Bar[];
  note: string;
};

function level(a: number, b: number, ratio: number) {
  return b - (b - a) * ratio;
}

function wilderAtr(bars: Bar[], period = 14): (number | null)[] {
  const out: (number | null)[] = Array(bars.length).fill(null);
  if (bars.length <= period) return out;
  const tr: number[] = [];
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    const prev = i > 0 ? bars[i - 1].close : bar.close;
    tr.push(Math.max(bar.high - bar.low, Math.abs(bar.high - prev), Math.abs(bar.low - prev)));
  }
  let seed = 0;
  for (let i = 0; i < period; i += 1) seed += tr[i];
  let atr = seed / period;
  out[period - 1] = atr;
  for (let i = period; i < bars.length; i += 1) {
    atr = (atr * (period - 1) + tr[i]) / period;
    out[i] = atr;
  }
  return out;
}

function sma(values: (number | null)[], period: number): (number | null)[] {
  const out: (number | null)[] = Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i += 1) {
    let sum = 0;
    let ok = true;
    for (let j = i - period + 1; j <= i; j += 1) {
      const value = values[j];
      if (value == null) {
        ok = false;
        break;
      }
      sum += value;
    }
    if (ok) out[i] = sum / period;
  }
  return out;
}

function pivots(bars: Bar[]) {
  const highs: { index: number; price: number }[] = [];
  const lows: { index: number; price: number }[] = [];
  for (let i = LEFT; i < bars.length - RIGHT; i += 1) {
    let high = true;
    let low = true;
    for (let j = i - LEFT; j <= i + RIGHT; j += 1) {
      if (j === i) continue;
      if (bars[j].high >= bars[i].high) high = false;
      if (bars[j].low <= bars[i].low) low = false;
    }
    if (high) highs.push({ index: i, price: bars[i].high });
    if (low) lows.push({ index: i, price: bars[i].low });
  }
  return { highs, lows };
}

export function readAbcd(symbol: string, name: string, bars: Bar[]): AbcdRead | null {
  if (bars.length < 40) return null;
  const last = bars.length - 1;
  const price = bars[last].close;
  const prev = bars[last - 1]?.close ?? price;
  const rsiLine = rsi(bars.map((bar) => bar.close), 14);
  const rsiMaLine = sma(rsiLine, 14);
  const atr = wilderAtr(bars);
  const { highs, lows } = pivots(bars);
  let b = highs.filter((item) => item.index >= last - LOOKBACK).sort((a, c) => c.price - a.price)[0] ?? null;
  let a: { index: number; price: number } | null = null;
  let c: { index: number; price: number } | null = null;
  if (b) {
    for (const low of lows) {
      if (low.index < b.index && low.index >= b.index - A_SCAN && (a == null || low.price < a.price)) a = low;
      if (low.index > b.index && (c == null || low.price < c.price)) c = low;
    }
  }
  const impulse = a && b ? ((b.price - a.price) / a.price) * 100 : 0;
  const valid = Boolean(a && b && c && c.price > a.price && c.price < b.price && impulse >= MIN_IMPULSE);
  const point = (tag: "A" | "B" | "C", item: { index: number; price: number }): AbcdPoint => ({
    name: tag,
    index: item.index,
    time: bars[item.index].time,
    price: item.price,
  });
  const targets: AbcdLevel[] = [];
  const fibs: { ratio: number; price: number }[] = [];
  let stop: number | null = null;
  let dPrice: number | null = null;
  let dBars: number | null = null;
  let upper: [number, number] | null = null;
  let lower: [number, number] | null = null;
  let bc: number | null = null;
  if (valid && a && b && c) {
    bc = (b.price - c.price) / (b.price - a.price);
    const atrC = atr[c.index];
    stop = atrC != null ? c.price - atrC * STOP_ATR : null;
    dPrice = c.price + (b.price - a.price) * CD_RATIO;
    dBars = Math.round((b.index - a.index) * CD_RATIO);
    upper = [level(a.price, b.price, 0.58), level(a.price, b.price, 0.65)];
    lower = [level(a.price, b.price, 0.786), level(a.price, b.price, 0.886)];
    fibs.push(...FIB.map((ratio) => ({ ratio, price: level(a.price, b.price, ratio) })));
    TARGETS.forEach((ratio, index) => {
      const target = level(a.price, b.price, ratio);
      if (target <= c.price) return;
      targets.push({ name: `TP${index + 1}`, price: target, hit: price >= target });
    });
  }
  const hits = targets.filter((item) => item.hit).length;
  const watch = [a ? point("A", a) : null, b ? point("B", b) : null, c ? point("C", c) : null].filter((item): item is AbcdPoint => item != null);
  let reason = "";
  if (!b) reason = "No pivot high in the last 250 bars.";
  else if (!a) reason = "No pivot low in the 80 bars before B.";
  else if (!c) reason = "No confirmed pivot low after B, so C is not drawn.";
  else if (impulse < MIN_IMPULSE) reason = "The A to B rise is under 30%.";
  else if (!(c.price > a.price && c.price < b.price)) reason = "C is not between A and B.";
  const state = valid ? (hits > 0 ? `${hits} TP below price: reference only` : "Levels above price") : "No confirmed major ABC";
  return {
    symbol,
    name,
    asOf: bars[last].time,
    price,
    changePct: prev > 0 ? ((price - prev) / prev) * 100 : 0,
    valid,
    points: valid && a && b && c ? [point("A", a), point("B", b), point("C", c)] : [],
    watch: valid ? [] : watch,
    bc,
    stop,
    dPrice,
    dBars,
    targets,
    fibs,
    upper,
    lower,
    state,
    reason,
    rsi: rsiLine[last],
    rsiMa: rsiMaLine[last],
    rsiLine,
    rsiMaLine,
    bars,
    note: "Major swing. B is the highest confirmed high in 250 bars, A the deepest low in the 80 bars before it, C the deepest low after B. D is 1.2×AB, an assumption. Pivots confirm 5 bars later. Study, not advice.",
  };
}

export function rankAbcd(items: { symbol: string; name: string; bars: Bar[] }[]): AbcdRead[] {
  const found: AbcdRead[] = [];
  for (const item of items) {
    if (item.bars.length < 40) continue;
    const read = readAbcd(item.symbol, item.name, item.bars);
    if (read?.valid) found.push(read);
  }
  found.sort((a, b) => {
    const open = (read: AbcdRead) => (read.targets.some((target) => !target.hit) ? 0 : 1);
    const hits = (read: AbcdRead) => read.targets.filter((target) => target.hit).length;
    return open(a) - open(b) || hits(a) - hits(b) || a.symbol.localeCompare(b.symbol);
  });
  return found;
}
