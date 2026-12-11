import type { Bar } from "./bars.ts";
import type { Settings } from "./settings.ts";
import { weekFriday } from "./time.ts";

export type Bias = "LONG" | "SHORT" | "NONE";
export type Impulse = "green" | "red" | "blue";
export type Grade = "A" | "B" | "C" | "D";
export type WeeklyTrend = "up" | "down" | "flat";

export type ScorePart = {
  id: string;
  label: string;
  points: number;
  max: number;
};

export type Zone = {
  side: "demand" | "supply";
  bottom: number;
  top: number;
  from: string;
  to: string;
};

export type LinePoint = { time: string; value: number };

export type LevelLine = {
  price: number;
  title: string;
  tone: "accent" | "down" | "up" | "muted" | "fg";
};

export type ChartModel = {
  bars: Bar[];
  ema13: LinePoint[];
  ema50: LinePoint[];
  ema100: LinePoint[];
  ema200: LinePoint[];
  vwap: LinePoint[];
  zones: Zone[];
  poc: number | null;
  vah: number | null;
  val: number | null;
  levels: LevelLine[];
};

export type ScanRow = {
  symbol: string;
  name: string;
  sector: string;
  close: number;
  bias: Bias;
  score: number;
  grade: Grade;
  impulse: Impulse;
  weeklyTrend: WeeklyTrend;
  entry: number | null;
  stop: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  risk: number | null;
  nextLevel: number | null;
  nextLevelLabel: string | null;
  rToLevel: number | null;
  shares: number;
  positionValue: number;
  nearDemand: boolean;
  nearSupply: boolean;
  baseBreakout: boolean;
  baseBreakdown: boolean;
  avgVolume20: number;
  /** Nearest daily swing high above price. A pool, not a buy signal. */
  buySide: number | null;
  /** Nearest daily swing low below price. A pool, not a sell signal. */
  sellSide: number | null;
  /** Which pool is closer. */
  liquiditySide: "above" | "below" | "none";
  /** Percent distance to the closer pool. */
  liquidityDist: number | null;
  /** Last bar volume divided by the 20-day average. */
  volMultiple: number | null;
  /** Highest high of the last 252 sessions. */
  high52: number | null;
  /** Lowest low of the last 252 sessions. */
  low52: number | null;
  /** Percent the close sits below the 52-week high. */
  distHigh52: number | null;
  rsi: number | null;
  adx: number | null;
  /** Classic floor pivot from yesterday's high, low and close. */
  pivot: number | null;
  r1: number | null;
  s1: number | null;
  bearPower: number | null;
  bullPower: number | null;
  /** Points this bear reading would score on a long. */
  bearScore: number;
  /** Points this bull reading would score on a short. */
  bullScore: number;
  rs20: number | null;
  /** Member of the KMI All Share index, after stripping an XD suffix. */
  kmi: boolean;
  /** How the entry was chosen. */
  setup: "breakout" | "pullback" | "watch";
  /** Stop is wider than one ordinary PSX circuit, so a gap can pass it. */
  circuitRisk: boolean;
  parts: ScorePart[];
  triggered: boolean;
};

export type Evaluation = {
  row: ScanRow | null;
  chart: ChartModel | null;
  skip: string | null;
};

const MIN_BARS = 120;
const PIVOT = 5;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function gradeOf(score: number): Grade {
  if (score >= 75) return "A";
  if (score >= 60) return "B";
  if (score >= 45) return "C";
  return "D";
}

/** SMA-seeded EMA. Null until `period` values exist. */
export function ema(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function atr(bars: Bar[], period = 14): (number | null)[] {
  const out: (number | null)[] = Array(bars.length).fill(null);
  if (bars.length < period) return out;
  const tr: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    if (i === 0) tr.push(bars[i].high - bars[i].low);
    else {
      const prev = bars[i - 1].close;
      tr.push(
        Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - prev), Math.abs(bars[i].low - prev)),
      );
    }
  }
  let sum = 0;
  for (let i = 0; i < period; i++) sum += tr[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < tr.length; i++) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

/** Wilder RSI. Null until `period` changes exist. */
export function rsi(closes: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const delta = closes[i] - closes[i - 1];
    if (delta >= 0) gain += delta;
    else loss -= delta;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  const value = (g: number, l: number) => (l === 0 ? 100 : 100 - 100 / (1 + g / l));
  out[period] = value(avgGain, avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const delta = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (delta > 0 ? delta : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (delta < 0 ? -delta : 0)) / period;
    out[i] = value(avgGain, avgLoss);
  }
  return out;
}

/** Wilder ADX(14). Measures trend strength, not direction. */
export function adx(bars: Bar[], period = 14): (number | null)[] {
  const out: (number | null)[] = Array(bars.length).fill(null);
  if (bars.length < period * 2 + 1) return out;
  const tr: number[] = [];
  const plusDM: number[] = [];
  const minusDM: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const up = bars[i].high - bars[i - 1].high;
    const down = bars[i - 1].low - bars[i].low;
    plusDM.push(up > down && up > 0 ? up : 0);
    minusDM.push(down > up && down > 0 ? down : 0);
    const prev = bars[i - 1].close;
    tr.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - prev), Math.abs(bars[i].low - prev)));
  }
  let trS = 0;
  let plusS = 0;
  let minusS = 0;
  for (let i = 0; i < period; i++) {
    trS += tr[i];
    plusS += plusDM[i];
    minusS += minusDM[i];
  }
  const dx: number[] = [];
  const at: number[] = [];
  const push = (barIndex: number) => {
    const plusDI = trS === 0 ? 0 : (100 * plusS) / trS;
    const minusDI = trS === 0 ? 0 : (100 * minusS) / trS;
    const den = plusDI + minusDI;
    dx.push(den === 0 ? 0 : (100 * Math.abs(plusDI - minusDI)) / den);
    at.push(barIndex);
  };
  push(period);
  for (let i = period; i < tr.length; i++) {
    trS = trS - trS / period + tr[i];
    plusS = plusS - plusS / period + plusDM[i];
    minusS = minusS - minusS / period + minusDM[i];
    push(i + 1);
  }
  if (dx.length < period) return out;
  let value = 0;
  for (let i = 0; i < period; i++) value += dx[i];
  value /= period;
  out[at[period - 1]] = value;
  for (let i = period; i < dx.length; i++) {
    value = (value * (period - 1) + dx[i]) / period;
    out[at[i]] = value;
  }
  return out;
}

export function macd(closes: number[]): {
  line: (number | null)[];
  hist: (number | null)[];
} {
  const e12 = ema(closes, 12);
  const e26 = ema(closes, 26);
  const line: (number | null)[] = closes.map((_, i) =>
    e12[i] != null && e26[i] != null ? (e12[i] as number) - (e26[i] as number) : null,
  );
  const compact: number[] = [];
  const idx: number[] = [];
  line.forEach((v, i) => {
    if (v != null) {
      compact.push(v);
      idx.push(i);
    }
  });
  const signal = ema(compact, 9);
  const hist: (number | null)[] = Array(closes.length).fill(null);
  signal.forEach((s, j) => {
    if (s == null) return;
    hist[idx[j]] = compact[j] - s;
  });
  return { line, hist };
}

function forceIndex(bars: Bar[]): (number | null)[] {
  const raw: number[] = [];
  const idx: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    raw.push((bars[i].close - bars[i - 1].close) * bars[i].volume);
    idx.push(i);
  }
  const series = ema(raw, 2);
  const out: (number | null)[] = Array(bars.length).fill(null);
  series.forEach((v, j) => {
    if (v != null) out[idx[j]] = v;
  });
  return out;
}

function monthlyVwap(bars: Bar[]): (number | null)[] {
  const out: (number | null)[] = Array(bars.length).fill(null);
  let month = "";
  let pv = 0;
  let vol = 0;
  for (let i = 0; i < bars.length; i++) {
    const m = bars[i].time.slice(0, 7);
    if (m !== month) {
      month = m;
      pv = 0;
      vol = 0;
    }
    const typical = (bars[i].high + bars[i].low + bars[i].close) / 3;
    pv += typical * bars[i].volume;
    vol += bars[i].volume;
    out[i] = vol > 0 ? pv / vol : bars[i].close;
  }
  return out;
}

type Profile = { poc: number | null; vah: number | null; val: number | null };

function volumeProfile(bars: Bar[]): Profile {
  const slice = bars.slice(-200);
  if (slice.length === 0) return { poc: null, vah: null, val: null };
  let min = Infinity;
  let max = -Infinity;
  for (const b of slice) {
    min = Math.min(min, b.low, b.close);
    max = Math.max(max, b.high, b.close);
  }
  const bins = 24;
  if (!(max > min)) {
    return { poc: min, vah: min, val: min };
  }
  const width = (max - min) / bins;
  const vols = Array(bins).fill(0);
  for (const b of slice) {
    const low = Math.min(b.low, b.high);
    const high = Math.max(b.low, b.high);
    let from = Math.floor((low - min) / width);
    let to = Math.floor((high - min) / width);
    if (from < 0) from = 0;
    if (to >= bins) to = bins - 1;
    if (from > to) from = to;
    const each = b.volume / (to - from + 1);
    for (let i = from; i <= to; i++) vols[i] += each;
  }
  let poc = 0;
  for (let i = 1; i < bins; i++) if (vols[i] > vols[poc]) poc = i;
  const total = vols.reduce((a, b) => a + b, 0);
  let lo = poc;
  let hi = poc;
  let acc = vols[poc];
  const target = total * 0.7;
  while (acc < target && (lo > 0 || hi < bins - 1)) {
    const up = hi < bins - 1 ? vols[hi + 1] : -1;
    const down = lo > 0 ? vols[lo - 1] : -1;
    if (up >= down) {
      hi += 1;
      acc += vols[hi];
    } else {
      lo -= 1;
      acc += vols[lo];
    }
  }
  return {
    poc: min + (poc + 0.5) * width,
    val: min + lo * width,
    vah: min + (hi + 1) * width,
  };
}

type RawZone = { side: "demand" | "supply"; bottom: number; top: number; index: number };

function collectZones(bars: Bar[], atrs: (number | null)[]): RawZone[] {
  const demand: RawZone[] = [];
  const supply: RawZone[] = [];
  const last = bars.length - 1;
  for (let i = PIVOT; i <= last - PIVOT; i++) {
    const a = atrs[i];
    if (a == null || a <= 0) continue;
    let pivotLow = true;
    let pivotHigh = true;
    for (let j = i - PIVOT; j <= i + PIVOT; j++) {
      if (j === i) continue;
      if (bars[j].low <= bars[i].low) pivotLow = false;
      if (bars[j].high >= bars[i].high) pivotHigh = false;
    }
    if (pivotLow) {
      let rally = -Infinity;
      for (let j = i + 1; j <= i + PIVOT; j++) rally = Math.max(rally, bars[j].high);
      if (rally - bars[i].low >= 2 * a) {
        const top = Math.min(bars[i].open, bars[i].close);
        demand.push({ side: "demand", bottom: bars[i].low, top: Math.max(top, bars[i].low), index: i });
      }
    }
    if (pivotHigh) {
      let drop = Infinity;
      for (let j = i + 1; j <= i + PIVOT; j++) drop = Math.min(drop, bars[j].low);
      if (bars[i].high - drop >= 2 * a) {
        const bottom = Math.max(bars[i].open, bars[i].close);
        supply.push({ side: "supply", bottom: Math.min(bottom, bars[i].high), top: bars[i].high, index: i });
      }
    }
  }
  const alive = (zones: RawZone[], side: "demand" | "supply") => {
    const kept: RawZone[] = [];
    for (const z of zones) {
      let broken = false;
      for (let i = z.index + 1; i < bars.length; i++) {
        if (side === "demand" && bars[i].close < z.bottom) {
          broken = true;
          break;
        }
        if (side === "supply" && bars[i].close > z.top) {
          broken = true;
          break;
        }
      }
      if (!broken) kept.push(z);
    }
    kept.sort((a, b) => b.index - a.index);
    return kept.slice(0, 3);
  };
  return [...alive(demand, "demand"), ...alive(supply, "supply")];
}

function pivotPrices(bars: Bar[]): { highs: number[]; lows: number[] } {
  const highs: number[] = [];
  const lows: number[] = [];
  const start = Math.max(PIVOT, bars.length - 250);
  const end = bars.length - 1 - PIVOT;
  for (let i = start; i <= end; i++) {
    let pivotLow = true;
    let pivotHigh = true;
    for (let j = i - PIVOT; j <= i + PIVOT; j++) {
      if (j === i) continue;
      if (bars[j].low <= bars[i].low) pivotLow = false;
      if (bars[j].high >= bars[i].high) pivotHigh = false;
    }
    if (pivotHigh) highs.push(bars[i].high);
    if (pivotLow) lows.push(bars[i].low);
  }
  return { highs, lows };
}

function nearestAbove(prices: number[], close: number): number | null {
  let best: number | null = null;
  for (const price of prices) {
    if (!(price > close)) continue;
    if (best == null || price < best) best = price;
  }
  return best;
}

function nearestBelow(prices: number[], close: number): number | null {
  let best: number | null = null;
  for (const price of prices) {
    if (!(price < close)) continue;
    if (best == null || price > best) best = price;
  }
  return best;
}

type Week = { friday: string; open: number; high: number; low: number; close: number };

function completedWeeks(bars: Bar[], session: string): Week[] {
  const groups = new Map<string, Bar[]>();
  for (const bar of bars) {
    const friday = weekFriday(bar.time);
    if (friday > session) continue;
    const list = groups.get(friday);
    if (list) list.push(bar);
    else groups.set(friday, [bar]);
  }
  return [...groups.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([friday, days]) => {
      let high = -Infinity;
      let low = Infinity;
      for (const d of days) {
        high = Math.max(high, d.high);
        low = Math.min(low, d.low);
      }
      return {
        friday,
        open: days[0].open,
        high,
        low,
        close: days[days.length - 1].close,
      };
    });
}

type WeeklyRead = {
  trend: WeeklyTrend;
  slopeUp: boolean;
  slopeDown: boolean;
  macdAbove: boolean;
  macdBelow: boolean;
  aboveEma: boolean;
  belowEma: boolean;
};

function readWeekly(bars: Bar[], session: string): WeeklyRead {
  const empty: WeeklyRead = {
    trend: "flat",
    slopeUp: false,
    slopeDown: false,
    macdAbove: false,
    macdBelow: false,
    aboveEma: false,
    belowEma: false,
  };
  const weeks = completedWeeks(bars, session);
  if (weeks.length < 40) return empty;
  const closes = weeks.map((w) => w.close);
  const { line, hist } = macd(closes);
  const ema13 = ema(closes, 13);
  const last = weeks.length - 1;
  const h0 = hist[last];
  const h1 = hist[last - 1];
  const m0 = line[last];
  const e0 = ema13[last];
  if (h0 == null || h1 == null) return empty;
  const slope = h0 - h1;
  const trend: WeeklyTrend = slope > 0 ? "up" : slope < 0 ? "down" : "flat";
  return {
    trend,
    slopeUp: slope > 0,
    slopeDown: slope < 0,
    macdAbove: m0 != null && m0 > 0,
    macdBelow: m0 != null && m0 < 0,
    aboveEma: e0 != null && weeks[last].close > e0,
    belowEma: e0 != null && weeks[last].close < e0,
  };
}

function linePoints(bars: Bar[], series: (number | null)[], from: number): LinePoint[] {
  const pts: LinePoint[] = [];
  for (let i = from; i < bars.length; i++) {
    const v = series[i];
    if (v != null) pts.push({ time: bars[i].time, value: v });
  }
  return pts;
}

function positionSize(settings: Settings, entry: number, risk: number) {
  if (!(entry > 0) || !(risk > 0) || !(settings.capital > 0)) {
    return { shares: 0, positionValue: 0 };
  }
  const lot = settings.lotSize >= 1 ? settings.lotSize : 1;
  const budget = settings.capital * (settings.riskPct / 100);
  const raw = Math.min(budget / risk, settings.capital / entry);
  const shares = Math.floor(raw / lot) * lot;
  const safe = Math.max(0, shares);
  return { shares: safe, positionValue: safe * entry };
}

function scoreLong(flags: {
  slopeUp: boolean;
  macdAbove: boolean;
  aboveEma: boolean;
  forceNeg: boolean;
  bearRising: boolean;
  bearNeg: boolean;
  impulse: Impulse;
  nearDemand: boolean;
  baseBreakout: boolean;
  above200: boolean;
  adxTrend: boolean;
}): ScorePart[] {
  const bearPts = flags.bearRising ? 15 : flags.bearNeg ? 5 : 0;
  const impulsePts = flags.impulse === "green" ? 10 : flags.impulse === "blue" ? 5 : 0;
  const bearWhy = flags.bearRising ? "below zero and rising" : flags.bearNeg ? "below zero" : "not below zero";
  return [
    { id: "wslope", label: "Weekly histogram slope up", points: flags.slopeUp ? 20 : 0, max: 20 },
    { id: "wzero", label: "Weekly MACD above zero", points: flags.macdAbove ? 5 : 0, max: 5 },
    { id: "wema", label: "Weekly close above EMA 13", points: flags.aboveEma ? 5 : 0, max: 5 },
    { id: "fi", label: "Force Index pullback (< 0)", points: flags.forceNeg ? 15 : 0, max: 15 },
    { id: "power", label: `Bear power ${bearWhy}`, points: bearPts, max: 15 },
    { id: "impulse", label: "Impulse green (blue scores 5)", points: impulsePts, max: 10 },
    { id: "zone", label: "Near demand", points: flags.nearDemand ? 10 : 0, max: 10 },
    { id: "base", label: "Base breakout", points: flags.baseBreakout ? 10 : 0, max: 10 },
    { id: "ema200", label: "Close above EMA 200", points: flags.above200 ? 5 : 0, max: 5 },
    { id: "adx", label: "ADX at least 20", points: flags.adxTrend ? 5 : 0, max: 5 },
  ];
}

function scoreShort(flags: {
  slopeDown: boolean;
  macdBelow: boolean;
  belowEma: boolean;
  forcePos: boolean;
  bullFalling: boolean;
  bullPos: boolean;
  impulse: Impulse;
  nearSupply: boolean;
  baseBreakdown: boolean;
  below200: boolean;
  adxTrend: boolean;
}): ScorePart[] {
  const bullPts = flags.bullFalling ? 15 : flags.bullPos ? 5 : 0;
  const impulsePts = flags.impulse === "red" ? 10 : flags.impulse === "blue" ? 5 : 0;
  const bullWhy = flags.bullFalling ? "above zero and falling" : flags.bullPos ? "above zero" : "not above zero";
  return [
    { id: "wslope", label: "Weekly histogram slope down", points: flags.slopeDown ? 20 : 0, max: 20 },
    { id: "wzero", label: "Weekly MACD below zero", points: flags.macdBelow ? 5 : 0, max: 5 },
    { id: "wema", label: "Weekly close below EMA 13", points: flags.belowEma ? 5 : 0, max: 5 },
    { id: "fi", label: "Force Index bounce (> 0)", points: flags.forcePos ? 15 : 0, max: 15 },
    { id: "power", label: `Bull power ${bullWhy}`, points: bullPts, max: 15 },
    { id: "impulse", label: "Impulse red (blue scores 5)", points: impulsePts, max: 10 },
    { id: "zone", label: "Near supply", points: flags.nearSupply ? 10 : 0, max: 10 },
    { id: "base", label: "Base breakdown", points: flags.baseBreakdown ? 10 : 0, max: 10 },
    { id: "ema200", label: "Close below EMA 200", points: flags.below200 ? 5 : 0, max: 5 },
    { id: "adx", label: "ADX at least 20", points: flags.adxTrend ? 5 : 0, max: 5 },
  ];
}

export function sumParts(parts: ScorePart[]): number {
  return parts.reduce((s, p) => s + p.points, 0);
}

/** Ordinary PSX circuit. A stop wider than this can be skipped by a gap. */
const PSX_CIRCUIT = 0.075;

function beyond(side: "LONG" | "SHORT", price: number, wall: number) {
  return side === "LONG" ? price > wall + 0.009 : price < wall - 0.009;
}

/** Measured 1R, 2R and 3R, cut off at the first level price has already reacted to. */
function placeTargets(entry: number, risk: number, side: "LONG" | "SHORT", obstacles: { price: number; label: string }[]) {
  const at = (mult: number) => round2(side === "LONG" ? entry + risk * mult : entry - risk * mult);
  const walls = obstacles.filter((item) => beyond(side, item.price, entry));
  const first = walls[0];
  const measured = [at(1), at(2), at(3)].filter((price) => price > 0 && (!first || !beyond(side, price, first.price)));
  const prices = [...walls.map((item) => round2(item.price)), ...measured];
  prices.sort((a, b) => (side === "LONG" ? a - b : b - a));
  const unique: number[] = [];
  for (const price of prices) {
    if (unique.some((kept) => Math.abs(kept - price) < 0.01)) continue;
    unique.push(price);
    if (unique.length === 3) break;
  }
  return { tp1: unique[0] ?? null, tp2: unique[1] ?? null, tp3: unique[2] ?? null };
}

export function evaluateSymbol(
  meta: { symbol: string; name: string; sector: string },
  bars: Bar[],
  settings: Settings,
  session: string,
  benchmark: Bar[] = [],
  kmi: ReadonlySet<string> = new Set(),
): Evaluation {
  if (bars.length < MIN_BARS) {
    return { row: null, chart: null, skip: `Only ${bars.length} daily bars (need ${MIN_BARS}).` };
  }
  const last = bars.length - 1;
  const close = bars[last].close;
  let volSum = 0;
  const volN = Math.min(20, bars.length);
  for (let i = last; i > last - volN; i--) volSum += bars[i].volume;
  const avgVolume20 = volSum / volN;
  if (avgVolume20 < settings.minAvgVolume || close < settings.minPrice) {
    return {
      row: null,
      chart: null,
      skip: `Illiquid: 20-day average volume ${Math.round(avgVolume20).toLocaleString("en-PK")}, price ${close.toFixed(2)}.`,
    };
  }

  const closes = bars.map((b) => b.close);
  const ema13 = ema(closes, 13);
  const ema50 = ema(closes, 50);
  const ema100 = ema(closes, 100);
  const ema200 = ema(closes, 200);
  const { hist } = macd(closes);
  const atrs = atr(bars, 14);
  const rsiSeries = rsi(closes, 14);
  const adxSeries = adx(bars, 14);
  const force = forceIndex(bars);
  const vwap = monthlyVwap(bars);
  const weekly = readWeekly(bars, session);

  const e0 = ema13[last];
  const e1 = ema13[last - 1];
  const h0 = hist[last];
  const h1 = hist[last - 1];
  const emaRising = e0 != null && e1 != null && e0 > e1;
  const emaFalling = e0 != null && e1 != null && e0 < e1;
  const histRising = h0 != null && h1 != null && h0 > h1;
  const histFalling = h0 != null && h1 != null && h0 < h1;
  let impulse: Impulse = "blue";
  if (emaRising && histRising) impulse = "green";
  else if (emaFalling && histFalling) impulse = "red";

  let bias: Bias = "NONE";
  if (weekly.slopeUp && impulse !== "red") bias = "LONG";
  else if (weekly.slopeDown && impulse !== "green") bias = "SHORT";

  const bear: (number | null)[] = bars.map((b, i) => (ema13[i] == null ? null : b.low - (ema13[i] as number)));
  const bull: (number | null)[] = bars.map((b, i) => (ema13[i] == null ? null : b.high - (ema13[i] as number)));
  const bear0 = bear[last];
  const bear1 = bear[last - 1];
  const bull0 = bull[last];
  const bull1 = bull[last - 1];
  const atrNow = atrs[last];

  const zones = collectZones(bars, atrs);
  const demand = zones.filter((z) => z.side === "demand");
  const supply = zones.filter((z) => z.side === "supply");
  const nearDemand =
    atrNow != null &&
    demand.some((z) => close >= z.bottom && close <= z.top + atrNow);
  const nearSupply =
    atrNow != null &&
    supply.some((z) => close <= z.top && close >= z.bottom - atrNow);

  let baseBreakout = false;
  let baseBreakdown = false;
  const y = last - 1;
  const baseStart = y - 14;
  if (baseStart >= 0 && atrs[y] != null && (atrs[y] as number) > 0) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let i = baseStart; i <= y; i++) {
      hi = Math.max(hi, bars[i].high);
      lo = Math.min(lo, bars[i].low);
    }
    const isBase = hi - lo <= 3 * (atrs[y] as number);
    if (isBase) {
      baseBreakout = close > hi;
      baseBreakdown = close < lo;
    }
  }

  const profile = volumeProfile(bars);
  const pivots = pivotPrices(bars);
  const buySide = nearestAbove(pivots.highs, close);
  const sellSide = nearestBelow(pivots.lows, close);
  const upDist = buySide == null ? null : ((buySide - close) / close) * 100;
  const downDist = sellSide == null ? null : ((close - sellSide) / close) * 100;
  let liquiditySide: ScanRow["liquiditySide"] = "none";
  let liquidityDist: number | null = null;
  if (upDist != null && (downDist == null || upDist <= downDist)) {
    liquiditySide = "above";
    liquidityDist = upDist;
  } else if (downDist != null) {
    liquiditySide = "below";
    liquidityDist = downDist;
  }
  const volMultiple = avgVolume20 > 0 ? bars[last].volume / avgVolume20 : null;
  const year = bars.slice(-252);
  let high52 = 0;
  let low52 = Infinity;
  for (const bar of year) {
    if (bar.high > high52) high52 = bar.high;
    if (bar.low < low52) low52 = bar.low;
  }
  const distHigh52 = high52 > 0 ? ((high52 - close) / high52) * 100 : null;
  const rsiNow = rsiSeries[last];
  const adxNow = adxSeries[last];
  const pivot = (bars[y].high + bars[y].low + bars[y].close) / 3;
  const r1 = 2 * pivot - bars[y].low;
  const s1 = 2 * pivot - bars[y].high;
  const indexClose = new Map<string, number>();
  for (const bar of benchmark) indexClose.set(bar.time, bar.close);
  const aligned: number[] = [];
  for (const bar of bars) {
    const index = indexClose.get(bar.time);
    if (index && index > 0) aligned.push(bar.close / index);
  }
  let rs20: number | null = null;
  if (aligned.length > 20) {
    const now = aligned[aligned.length - 1];
    const then = aligned[aligned.length - 1 - 20];
    if (then > 0) rs20 = (now / then - 1) * 100;
  }
  const baseSymbol = meta.symbol.endsWith("XD") && meta.symbol.length > 2 ? meta.symbol.slice(0, -2) : meta.symbol;
  const inKmi = kmi.has(meta.symbol) || kmi.has(baseSymbol);
  const ema200Last = ema200[last];
  const force0 = force[last];

  const parts =
    bias === "LONG"
      ? scoreLong({
          slopeUp: weekly.slopeUp,
          macdAbove: weekly.macdAbove,
          aboveEma: weekly.aboveEma,
          forceNeg: force0 != null && force0 < 0,
          bearRising: bear0 != null && bear1 != null && bear0 < 0 && bear0 > bear1,
          bearNeg: bear0 != null && bear0 < 0,
          impulse,
          nearDemand,
          baseBreakout,
          above200: ema200Last != null && close > ema200Last,
          adxTrend: adxNow != null && adxNow >= 20,
        })
      : bias === "SHORT"
        ? scoreShort({
            slopeDown: weekly.slopeDown,
            macdBelow: weekly.macdBelow,
            belowEma: weekly.belowEma,
            forcePos: force0 != null && force0 > 0,
            bullFalling: bull0 != null && bull1 != null && bull0 > 0 && bull0 < bull1,
            bullPos: bull0 != null && bull0 > 0,
            impulse,
            nearSupply,
            baseBreakdown,
            below200: ema200Last != null && close < ema200Last,
            adxTrend: adxNow != null && adxNow >= 20,
          })
        : [];
  let score = sumParts(parts);

  let swingLow = Infinity;
  let swingHigh = -Infinity;
  for (let i = Math.max(0, last - 9); i <= last; i++) {
    swingLow = Math.min(swingLow, bars[i].low);
    swingHigh = Math.max(swingHigh, bars[i].high);
  }

  let entry: number | null = null;
  let stop: number | null = null;
  let tp1: number | null = null;
  let tp2: number | null = null;
  let tp3: number | null = null;
  let risk: number | null = null;
  let nextLevel: number | null = null;
  let nextLevelLabel: string | null = null;
  let rToLevel: number | null = null;
  let pullback = false;

  if (atrNow != null && atrNow > 0) {
    const ema20Now = ema(closes, 20)[last];
    const ema50Now = ema50[last];
    const ema50Then = ema50[Math.max(0, last - 5)];
    const quiet = volMultiple != null && volMultiple < 1.5;
    const pullbackLong =
      bias === "LONG" &&
      ema50Now != null &&
      ema50Then != null &&
      ema50Now > ema50Then &&
      ema20Now != null &&
      bars[last].low <= ema20Now * 1.01 &&
      close >= ema20Now &&
      close > bars[last].open &&
      quiet &&
      close < bars[y].high;
    const pullbackShort =
      bias === "SHORT" &&
      ema50Now != null &&
      ema50Then != null &&
      ema50Now < ema50Then &&
      ema20Now != null &&
      bars[last].high >= ema20Now * 0.99 &&
      close <= ema20Now &&
      close < bars[last].open &&
      quiet &&
      close > bars[y].low;
    pullback = pullbackLong || pullbackShort;
    if (bias === "LONG") {
      entry = round2((pullbackLong ? bars[last].high : bars[y].high) + 0.01);
      let anchor = swingLow;
      for (const z of demand) {
        if (z.bottom < entry && Math.abs(z.bottom - swingLow) <= 2 * atrNow) anchor = Math.min(anchor, z.bottom);
      }
      stop = round2(anchor - 0.5 * atrNow);
      if (stop < entry) {
        risk = round2(entry - stop);
        const obstacles: { price: number; label: string }[] = [];
        for (const z of supply) if (z.bottom > entry) obstacles.push({ price: z.bottom, label: "Supply" });
        for (const p of pivots.highs) if (p > entry) obstacles.push({ price: p, label: "Pivot high" });
        if (profile.vah != null && profile.vah > entry) obstacles.push({ price: profile.vah, label: "VAH" });
        if (profile.poc != null && profile.poc > entry) obstacles.push({ price: profile.poc, label: "POC" });
        if (ema200Last != null && ema200Last > entry) obstacles.push({ price: ema200Last, label: "EMA 200" });
        obstacles.sort((a, b) => a.price - b.price);
        const placed = placeTargets(entry, risk, "LONG", obstacles);
        tp1 = placed.tp1;
        tp2 = placed.tp2;
        tp3 = placed.tp3;
        if (obstacles[0] && risk > 0) {
          nextLevel = obstacles[0].price;
          nextLevelLabel = obstacles[0].label;
          rToLevel = (nextLevel - entry) / risk;
        }
      } else {
        entry = null;
        stop = null;
      }
    } else if (bias === "SHORT") {
      entry = round2((pullbackShort ? bars[last].low : bars[y].low) - 0.01);
      let anchor = swingHigh;
      for (const z of supply) {
        if (z.top > entry && Math.abs(z.top - swingHigh) <= 2 * atrNow) anchor = Math.max(anchor, z.top);
      }
      stop = round2(anchor + 0.5 * atrNow);
      if (stop > entry) {
        risk = round2(stop - entry);
        const obstacles: { price: number; label: string }[] = [];
        for (const z of demand) if (z.top < entry) obstacles.push({ price: z.top, label: "Demand" });
        for (const p of pivots.lows) if (p < entry) obstacles.push({ price: p, label: "Pivot low" });
        if (profile.val != null && profile.val < entry) obstacles.push({ price: profile.val, label: "VAL" });
        if (profile.poc != null && profile.poc < entry) obstacles.push({ price: profile.poc, label: "POC" });
        if (ema200Last != null && ema200Last < entry) obstacles.push({ price: ema200Last, label: "EMA 200" });
        obstacles.sort((a, b) => b.price - a.price);
        const placed = placeTargets(entry, risk, "SHORT", obstacles);
        tp1 = placed.tp1;
        tp2 = placed.tp2;
        tp3 = placed.tp3;
        if (obstacles[0] && risk > 0) {
          nextLevel = obstacles[0].price;
          nextLevelLabel = obstacles[0].label;
          rToLevel = (entry - nextLevel) / risk;
        }
      } else {
        entry = null;
        stop = null;
      }
    }
  }
  if (entry == null) pullback = false;

  const sized =
    entry != null && risk != null ? positionSize(settings, entry, risk) : { shares: 0, positionValue: 0 };
  const triggered = entry != null && (bias === "LONG" ? close >= entry : close <= entry);
  const setup: ScanRow["setup"] = triggered ? "breakout" : pullback ? "pullback" : "watch";
  const circuitRisk = entry != null && risk != null && entry > 0 && risk / entry > PSX_CIRCUIT;
  if (rToLevel != null && rToLevel < 1.5) score = Math.min(score, 59);
  if (bias === "LONG" && triggered && (volMultiple == null || volMultiple < 1.5)) score = Math.min(score, 74);
  if (bias === "SHORT" && triggered && (volMultiple == null || volMultiple < 1.5)) score = Math.min(score, 74);
  if (bias === "LONG" && rsiNow != null && rsiNow >= 70) score = Math.min(score, 69);
  if (bias === "SHORT" && rsiNow != null && rsiNow <= 30) score = Math.min(score, 69);
  if (bias === "LONG" && rs20 != null && rs20 < 0) score = Math.min(score, 74);
  if (bias === "SHORT" && rs20 != null && rs20 > 0) score = Math.min(score, 74);
  const ema50Now = ema50[last];
  if (adxNow != null && adxNow < 18) score = Math.min(score, 59);
  if (bias === "LONG" && ema50Now != null && close < ema50Now) score = Math.min(score, 59);
  if (bias === "SHORT" && ema50Now != null && close > ema50Now) score = Math.min(score, 59);
  if (circuitRisk) score = Math.min(score, 59);

  const viewFrom = Math.max(0, bars.length - 200);
  const view = bars.slice(viewFrom);
  const firstTime = view[0].time;
  const lastTime = view[view.length - 1].time;
  const chartZones: Zone[] = zones.map((z) => ({
    side: z.side,
    bottom: z.bottom,
    top: z.top,
    from: bars[z.index].time < firstTime ? firstTime : bars[z.index].time,
    to: lastTime,
  }));

  const levels: LevelLine[] = [];
  if (entry != null) levels.push({ price: entry, title: "Entry", tone: "accent" });
  if (stop != null) levels.push({ price: stop, title: "SL", tone: "down" });
  if (tp1 != null) levels.push({ price: tp1, title: "TP1", tone: "up" });
  if (tp2 != null) levels.push({ price: tp2, title: "TP2", tone: "up" });
  if (tp3 != null) levels.push({ price: tp3, title: "TP3", tone: "up" });
  if (profile.poc != null) levels.push({ price: profile.poc, title: "POC", tone: "fg" });
  if (profile.vah != null) levels.push({ price: profile.vah, title: "VAH", tone: "muted" });
  if (profile.val != null) levels.push({ price: profile.val, title: "VAL", tone: "muted" });
  if (buySide != null) levels.push({ price: buySide, title: "Buy-side", tone: "down" });
  if (sellSide != null) levels.push({ price: sellSide, title: "Sell-side", tone: "up" });

  const row: ScanRow = {
    symbol: meta.symbol,
    name: meta.name,
    sector: meta.sector || "Unclassified",
    close,
    bias,
    score,
    grade: gradeOf(score),
    impulse,
    weeklyTrend: weekly.trend,
    entry,
    stop,
    tp1,
    tp2,
    tp3,
    risk,
    nextLevel,
    nextLevelLabel,
    rToLevel,
    shares: sized.shares,
    positionValue: sized.positionValue,
    nearDemand,
    nearSupply,
    baseBreakout,
    baseBreakdown,
    avgVolume20,
    buySide: buySide == null ? null : round2(buySide),
    sellSide: sellSide == null ? null : round2(sellSide),
    liquiditySide,
    liquidityDist: liquidityDist == null ? null : Math.round(liquidityDist * 100) / 100,
    volMultiple: volMultiple == null ? null : Math.round(volMultiple * 100) / 100,
    high52: high52 > 0 ? round2(high52) : null,
    low52: Number.isFinite(low52) ? round2(low52) : null,
    distHigh52: distHigh52 == null ? null : Math.round(distHigh52 * 100) / 100,
    rsi: rsiNow == null ? null : Math.round(rsiNow * 10) / 10,
    adx: adxNow == null ? null : Math.round(adxNow * 10) / 10,
    pivot: round2(pivot),
    r1: round2(r1),
    s1: round2(s1),
    bearPower: bear0 == null ? null : round2(bear0),
    bullPower: bull0 == null ? null : round2(bull0),
    bearScore: bear0 != null && bear0 < 0 && bear1 != null && bear0 > bear1 ? 15 : bear0 != null && bear0 < 0 ? 5 : 0,
    bullScore: bull0 != null && bull0 > 0 && bull1 != null && bull0 < bull1 ? 15 : bull0 != null && bull0 > 0 ? 5 : 0,
    rs20: rs20 == null ? null : Math.round(rs20 * 100) / 100,
    kmi: inKmi,
    setup,
    circuitRisk,
    parts,
    triggered,
  };

  const chart: ChartModel = {
    bars: view,
    ema13: linePoints(bars, ema13, viewFrom),
    ema50: linePoints(bars, ema50, viewFrom),
    ema100: linePoints(bars, ema100, viewFrom),
    ema200: linePoints(bars, ema200, viewFrom),
    vwap: linePoints(bars, vwap, viewFrom),
    zones: chartZones,
    poc: profile.poc,
    vah: profile.vah,
    val: profile.val,
    levels,
  };

  return { row, chart, skip: null };
}
