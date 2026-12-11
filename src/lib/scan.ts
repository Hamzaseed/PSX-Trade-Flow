import { exDatesFor, quarantineActive } from "./adjust.ts";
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
  /** Last bar volume divided by the 20-session average, today included. V2 does not read this. */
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
  /** Hysteresis bias for V2 relative strength. Displayed `bias` is the classic V1 read. */
  biasV2?: Bias;
  /** V2 score. Optional so cached V1 rows still load. RS rank is added by annotateRanks. */
  scoreV2?: number;
  /** V2 score before the universe RS points. */
  scoreV2Base?: number;
  gradeV2?: Grade;
  /** Hard reasons V2 will not call the row actionable. V1 score is unchanged. */
  blockers?: string[];
  /** Unverified open gap wider than one circuit, still inside the next 250 sessions. */
  corporateSuspect?: string | null;
  marketRegime?: "strong" | "neutral" | "weak";
  rs20Rank?: number | null;
  sectorRs20?: number | null;
  sectorRank?: number | null;
  entryDistPct?: number | null;
  entryDistAtr?: number | null;
  chaseR?: number | null;
  entryStatus?: "actionable" | "far" | "late";
  thinTrading?: boolean;
  lockRisk?: boolean;
  upDownVolume?: number | null;
  obvSlope?: -1 | 0 | 1;
  weeklyProvisional?: WeeklyTrend;
  freshDemand?: number;
  zoneTouches?: { side: "demand" | "supply"; bottom: number; top: number; touches: number; fresh: boolean }[];
  /** V2 points before the 0–100 cap. Ablation subtracts one field and regrades. Weights are not tuned here. */
  v2Parts?: { context: number; regime: number; volume: number; adx: number; setup: number; rs: number };
};

export type Evaluation = {
  row: ScanRow | null;
  chart: ChartModel | null;
  skip: string | null;
};

const MIN_BARS = 120;
const PIVOT = 5;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** A close at least 7% under the prior close in the last three sessions. Verified split sessions are ignored. */
export function recentLowerLock(symbol: string, bars: Bar[]): boolean {
  const last = bars.length - 1;
  if (last < 1) return false;
  const skip = exDatesFor(symbol);
  for (let i = Math.max(1, last - 2); i <= last; i += 1) {
    if (skip.has(bars[i].time)) continue;
    const prev = bars[i - 1].close;
    if (prev > 0 && bars[i].close <= prev * 0.93) return true;
  }
  return false;
}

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

/** Wilder ADX(14) plus the directional lines. `adx()` stays the strength-only series. */
export function adxFull(bars: Bar[], period = 14): {
  adx: (number | null)[];
  plusDI: (number | null)[];
  minusDI: (number | null)[];
} {
  const adx: (number | null)[] = Array(bars.length).fill(null);
  const plusDI: (number | null)[] = Array(bars.length).fill(null);
  const minusDI: (number | null)[] = Array(bars.length).fill(null);
  if (bars.length < period * 2 + 1) return { adx, plusDI, minusDI };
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
    const plus = trS === 0 ? 0 : (100 * plusS) / trS;
    const minus = trS === 0 ? 0 : (100 * minusS) / trS;
    plusDI[barIndex] = plus;
    minusDI[barIndex] = minus;
    const den = plus + minus;
    dx.push(den === 0 ? 0 : (100 * Math.abs(plus - minus)) / den);
    at.push(barIndex);
  };
  push(period);
  for (let i = period; i < tr.length; i++) {
    trS = trS - trS / period + tr[i];
    plusS = plusS - plusS / period + plusDM[i];
    minusS = minusS - minusS / period + minusDM[i];
    push(i + 1);
  }
  if (dx.length < period) return { adx, plusDI, minusDI };
  let value = 0;
  for (let i = 0; i < period; i++) value += dx[i];
  value /= period;
  adx[at[period - 1]] = value;
  for (let i = period; i < dx.length; i++) {
    value = (value * (period - 1) + dx[i]) / period;
    adx[at[i]] = value;
  }
  return { adx, plusDI, minusDI };
}

/** Wilder ADX(14). Measures trend strength, not direction. */
export function adx(bars: Bar[], period = 14): (number | null)[] {
  return adxFull(bars, period).adx;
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

type RawZone = { side: "demand" | "supply"; bottom: number; top: number; index: number; touches: number };

function collectZones(bars: Bar[], atrs: (number | null)[]): { scoring: RawZone[]; study: RawZone[] } {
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
        demand.push({ side: "demand", bottom: bars[i].low, top: Math.max(top, bars[i].low), index: i, touches: 0 });
      }
    }
    if (pivotHigh) {
      let drop = Infinity;
      for (let j = i + 1; j <= i + PIVOT; j++) drop = Math.min(drop, bars[j].low);
      if (bars[i].high - drop >= 2 * a) {
        const bottom = Math.max(bars[i].open, bars[i].close);
        supply.push({ side: "supply", bottom: Math.min(bottom, bars[i].high), top: bars[i].high, index: i, touches: 0 });
      }
    }
  }
  const alive = (zones: RawZone[], side: "demand" | "supply") => {
    const kept: RawZone[] = [];
    for (const z of zones) {
      let broken = false;
      let touches = 0;
      for (let i = z.index + 1; i < bars.length; i++) {
        if (side === "demand" && bars[i].close < z.bottom) {
          broken = true;
          break;
        }
        if (side === "supply" && bars[i].close > z.top) {
          broken = true;
          break;
        }
        if (bars[i].low <= z.top && bars[i].high >= z.bottom) touches += 1;
      }
      if (!broken) kept.push({ ...z, touches });
    }
    kept.sort((a, b) => b.index - a.index);
    return kept;
  };
  const pack = (zones: RawZone[]) => {
    const recent = zones.slice(0, 3);
    const seen = new Set(recent.map((z) => z.index));
    const study = [...recent];
    for (const z of zones) {
      if (z.touches !== 0 || seen.has(z.index)) continue;
      seen.add(z.index);
      study.push(z);
    }
    return { recent, study };
  };
  const demandKept = pack(alive(demand, "demand"));
  const supplyKept = pack(alive(supply, "supply"));
  return {
    scoring: [...demandKept.recent, ...supplyKept.recent],
    study: [...demandKept.study, ...supplyKept.study],
  };
}

type ClassicZone = { side: "demand" | "supply"; bottom: number; top: number; index: number };

/** Original V1 zones: unbroken pivots, newest three each side. No touch filter. */
function collectZonesClassic(bars: Bar[], atrs: (number | null)[]): ClassicZone[] {
  const demand: ClassicZone[] = [];
  const supply: ClassicZone[] = [];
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
  const alive = (zones: ClassicZone[], side: "demand" | "supply") => {
    const kept: ClassicZone[] = [];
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

function completedWeeks(bars: Bar[], session: string, openWeek = false): Week[] {
  const groups = new Map<string, Bar[]>();
  for (const bar of bars) {
    if (bar.time > session) continue;
    const friday = weekFriday(bar.time);
    if (!openWeek && friday > session) continue;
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

/**
 * Weekly MACD histogram must move by at least this fraction of weekly ATR
 * before the slope counts as up or down. On this feed the median move is about
 * 0.036× weekly ATR, and 0.15× silenced 98% of weeks. 0.02× is near the 25th
 * percentile, so only a small wiggle stays flat and does not flip the bias.
 */
export const WEEKLY_SLOPE_ATR = 0.02;

export function weeklySlopeFlags(slope: number, weekAtr: number | null, fraction = WEEKLY_SLOPE_ATR): { up: boolean; down: boolean } {
  const threshold = weekAtr != null && weekAtr > 0 ? weekAtr * fraction : 0;
  return { up: slope > threshold, down: slope < -threshold };
}

function readWeekly(bars: Bar[], session: string, openWeek = false, legacySlope = false, slopeAtr = WEEKLY_SLOPE_ATR): WeeklyRead {
  const empty: WeeklyRead = {
    trend: "flat",
    slopeUp: false,
    slopeDown: false,
    macdAbove: false,
    macdBelow: false,
    aboveEma: false,
    belowEma: false,
  };
  const weeks = completedWeeks(bars, session, openWeek);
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
  const weekBars: Bar[] = weeks.map((w) => ({ time: w.friday, open: w.open, high: w.high, low: w.low, close: w.close, volume: 0 }));
  const weekAtr = atr(weekBars, 14)[last];
  const flags = legacySlope ? { up: h0 > h1, down: h0 < h1 } : weeklySlopeFlags(h0 - h1, weekAtr, slopeAtr);
  const trend: WeeklyTrend = flags.up ? "up" : flags.down ? "down" : "flat";
  return {
    trend,
    slopeUp: flags.up,
    slopeDown: flags.down,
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

type PlanZone = { bottom: number; top: number };

function planTrade(
  side: Bias,
  bars: Bar[],
  last: number,
  close: number,
  atrNow: number | null,
  closes: number[],
  ema50: (number | null)[],
  quietVol: number | null,
  demand: PlanZone[],
  supply: PlanZone[],
  pivots: { highs: number[]; lows: number[] },
  profile: { poc: number | null; vah: number | null; val: number | null },
  ema200Last: number | null,
) {
  const y = last - 1;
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
    const quiet = quietVol != null && quietVol < 1.5;
    const pullbackLong =
      side === "LONG" &&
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
      side === "SHORT" &&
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
    if (side === "LONG") {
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
    } else if (side === "SHORT") {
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
  const triggered = entry != null && (side === "LONG" ? close >= entry : close <= entry);
  const setup: ScanRow["setup"] = triggered ? "breakout" : pullback ? "pullback" : "watch";
  const circuitRisk = entry != null && risk != null && entry > 0 && risk / entry > PSX_CIRCUIT;
  return { entry, stop, tp1, tp2, tp3, risk, nextLevel, nextLevelLabel, rToLevel, pullback, triggered, setup, circuitRisk };
}

export type MarketRegime = "strong" | "neutral" | "weak";

/** KSE-100 weekly slope plus where the close sits versus daily EMA 50 and EMA 200. Bars after `session` are ignored. */
export function marketRegimeOf(benchmark: Bar[], session: string, slopeAtr = WEEKLY_SLOPE_ATR): MarketRegime {
  const bars = benchmark.filter((bar) => bar.time <= session);
  if (bars.length < 200) return "neutral";
  const weekly = readWeekly(bars, session, false, false, slopeAtr);
  const closes = bars.map((bar) => bar.close);
  const ema50 = ema(closes, 50);
  const ema200 = ema(closes, 200);
  const last = bars.length - 1;
  const close = bars[last].close;
  const e50 = ema50[last];
  const e200 = ema200[last];
  if (e50 == null || e200 == null) return "neutral";
  if (weekly.slopeUp && close > e50 && close > e200) return "strong";
  if (weekly.slopeDown && close < e50 && close < e200) return "weak";
  return "neutral";
}

/** Opens that gap more than one PSX circuit from the previous close. Does not adjust prices. */
export function gapEvents(bars: Bar[], threshold = 0.12): { time: string; gapPct: number }[] {
  const out: { time: string; gapPct: number }[] = [];
  for (let i = 1; i < bars.length; i++) {
    const prev = bars[i - 1].close;
    if (!(prev > 0)) continue;
    const gap = (bars[i].open - prev) / prev;
    if (Math.abs(gap) > threshold) out.push({ time: bars[i].time, gapPct: Math.round(gap * 10000) / 100 });
  }
  return out;
}

function rsPoints(row: ScanRow): number {
  if (row.rs20Rank == null && row.sectorRank == null) return 0;
  const side = row.biasV2 ?? row.bias;
  const rs = row.rs20Rank == null ? 0 : side === "SHORT" ? 100 - row.rs20Rank : row.rs20Rank;
  const sector = row.sectorRank == null ? 0 : side === "SHORT" ? 100 - row.sectorRank : row.sectorRank;
  return Math.round((rs / 100) * 8 + (sector / 100) * 7);
}

/** Fill RS percentile fields and add them to score V2. Safe to call again. */
export function annotateRanks(rows: ScanRow[]) {
  const ranked = rows.filter((row) => row.rs20 != null).sort((a, b) => (a.rs20 as number) - (b.rs20 as number));
  ranked.forEach((row, index) => {
    row.rs20Rank = ranked.length === 1 ? 100 : Math.round((index / (ranked.length - 1)) * 1000) / 10;
  });
  for (const row of rows) if (row.rs20 == null) row.rs20Rank = null;
  const bySector = new Map<string, number[]>();
  for (const row of rows) {
    if (row.rs20 == null) continue;
    const list = bySector.get(row.sector) ?? [];
    list.push(row.rs20);
    bySector.set(row.sector, list);
  }
  const sectorMed = new Map<string, number>();
  for (const [sector, values] of bySector) {
    if (values.length < 5) continue;
    values.sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    const median = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
    sectorMed.set(sector, Math.round(median * 100) / 100);
  }
  const ordered = [...sectorMed.entries()].sort((a, b) => a[1] - b[1]);
  const sectorRank = new Map(ordered.map(([sector], index) => [sector, ordered.length === 1 ? 100 : Math.round((index / (ordered.length - 1)) * 1000) / 10]));
  for (const row of rows) {
    row.sectorRs20 = sectorMed.get(row.sector) ?? null;
    row.sectorRank = sectorRank.get(row.sector) ?? null;
    const rs = rsPoints(row);
    if (row.v2Parts) row.v2Parts = { ...row.v2Parts, rs };
    const base = row.scoreV2Base ?? row.scoreV2 ?? 0;
    row.scoreV2 = Math.max(0, Math.min(100, base + rs));
    row.gradeV2 = gradeOf(row.scoreV2);
  }
}

export function evaluateSymbol(
  meta: { symbol: string; name: string; sector: string },
  bars: Bar[],
  settings: Settings,
  session: string,
  benchmark: Bar[] = [],
  kmi: ReadonlySet<string> = new Set(),
  context: { marketRegime?: MarketRegime; legacyPhase1?: boolean; slopeAtr?: number; lite?: boolean } = {},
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
  const directional = adxFull(bars, 14);
  const adxSeries = directional.adx;
  const force = forceIndex(bars);
  const vwap = monthlyVwap(bars);
  // V1 keeps the pre-Phase-1 slope (any histogram change). V2 keeps the 0.02 ATR hysteresis.
  const weeklyV2 = readWeekly(bars, session, false, false, context.slopeAtr ?? WEEKLY_SLOPE_ATR);
  const weeklyV1 = readWeekly(bars, session, false, true);
  const provisional = readWeekly(bars, session, true);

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

  let biasV2: Bias = "NONE";
  if (weeklyV2.slopeUp && impulse !== "red") biasV2 = "LONG";
  else if (weeklyV2.slopeDown && impulse !== "green") biasV2 = "SHORT";
  let biasV1: Bias = "NONE";
  if (weeklyV1.slopeUp && impulse !== "red") biasV1 = "LONG";
  else if (weeklyV1.slopeDown && impulse !== "green") biasV1 = "SHORT";
  const bias = biasV2;

  const bear: (number | null)[] = bars.map((b, i) => (ema13[i] == null ? null : b.low - (ema13[i] as number)));
  const bull: (number | null)[] = bars.map((b, i) => (ema13[i] == null ? null : b.high - (ema13[i] as number)));
  const bear0 = bear[last];
  const bear1 = bear[last - 1];
  const bull0 = bull[last];
  const bull1 = bull[last - 1];
  const atrNow = atrs[last];

  const zoneBook = collectZones(bars, atrs);
  const demand = zoneBook.scoring.filter((z) => z.side === "demand");
  const supply = zoneBook.scoring.filter((z) => z.side === "supply");
  const classicZones = collectZonesClassic(bars, atrs);
  const classicDemand = classicZones.filter((z) => z.side === "demand");
  const classicSupply = classicZones.filter((z) => z.side === "supply");
  const nearDemand =
    atrNow != null &&
    classicDemand.some((z) => close >= z.bottom && close <= z.top + atrNow);
  const nearSupply =
    atrNow != null &&
    classicSupply.some((z) => close <= z.top && close >= z.bottom - atrNow);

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
  const volClassic = avgVolume20 > 0 ? bars[last].volume / avgVolume20 : null;
  let priorVol = 0;
  let priorN = 0;
  for (let i = last - 1; i >= 0 && priorN < 20; i -= 1) {
    priorVol += bars[i].volume;
    priorN += 1;
  }
  const priorAvg = priorN > 0 ? priorVol / priorN : 0;
  const volV2 = priorAvg > 0 ? bars[last].volume / priorAvg : null;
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
  const plusDI = directional.plusDI[last];
  const minusDI = directional.minusDI[last];
  const diUp = plusDI != null && minusDI != null && plusDI > minusDI;
  const diDown = plusDI != null && minusDI != null && minusDI > plusDI;
  const pivot = (bars[y].high + bars[y].low + bars[y].close) / 3;
  const r1 = 2 * pivot - bars[y].low;
  const s1 = 2 * pivot - bars[y].high;
  const indexClose = new Map<string, number>();
  for (const bar of benchmark) {
    if (bar.time > session) continue;
    indexClose.set(bar.time, bar.close);
  }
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
    biasV1 === "LONG"
      ? scoreLong({
          slopeUp: weeklyV1.slopeUp,
          macdAbove: weeklyV1.macdAbove,
          aboveEma: weeklyV1.aboveEma,
          forceNeg: force0 != null && force0 < 0,
          bearRising: bear0 != null && bear1 != null && bear0 < 0 && bear0 > bear1,
          bearNeg: bear0 != null && bear0 < 0,
          impulse,
          nearDemand,
          baseBreakout,
          above200: ema200Last != null && close > ema200Last,
          adxTrend: adxNow != null && adxNow >= 20,
        })
      : biasV1 === "SHORT"
        ? scoreShort({
            slopeDown: weeklyV1.slopeDown,
            macdBelow: weeklyV1.macdBelow,
            belowEma: weeklyV1.belowEma,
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

  const traded = planTrade(bias, bars, last, close, atrNow, closes, ema50, volV2, demand, supply, pivots, profile, ema200Last);
  const classic = planTrade(biasV1, bars, last, close, atrNow, closes, ema50, volClassic, classicDemand, classicSupply, pivots, profile, ema200Last);
  const { entry, stop, tp1, tp2, tp3, risk, nextLevel, nextLevelLabel, rToLevel, triggered, setup, circuitRisk } = traded;
  const sized =
    classic.entry != null && classic.risk != null ? positionSize(settings, classic.entry, classic.risk) : { shares: 0, positionValue: 0 };
  if (classic.rToLevel != null && classic.rToLevel < 1.5) score = Math.min(score, 59);
  if (biasV1 === "LONG" && classic.triggered && (volClassic == null || volClassic < 1.5)) score = Math.min(score, 74);
  if (biasV1 === "SHORT" && classic.triggered && (volClassic == null || volClassic < 1.5)) score = Math.min(score, 74);
  if (biasV1 === "LONG" && rsiNow != null && rsiNow >= 70) score = Math.min(score, 69);
  if (biasV1 === "SHORT" && rsiNow != null && rsiNow <= 30) score = Math.min(score, 69);
  if (biasV1 === "LONG" && rs20 != null && rs20 < 0) score = Math.min(score, 74);
  if (biasV1 === "SHORT" && rs20 != null && rs20 > 0) score = Math.min(score, 74);
  const ema50Now = ema50[last];
  if (adxNow != null && adxNow < 18) score = Math.min(score, 59);
  if (biasV1 === "LONG" && ema50Now != null && close < ema50Now) score = Math.min(score, 59);
  if (biasV1 === "SHORT" && ema50Now != null && close > ema50Now) score = Math.min(score, 59);
  if (classic.circuitRisk) score = Math.min(score, 59);

  let thinCount = 0;
  for (let i = Math.max(0, last - 19); i <= last; i += 1) {
    const bar = bars[i];
    if (bar.volume === 0 || (bar.open === bar.high && bar.high === bar.low && bar.low === bar.close)) thinCount += 1;
  }
  const thinTrading = thinCount >= 5;
  const lockRisk = recentLowerLock(meta.symbol, bars);
  let upVol = 0;
  let downVol = 0;
  for (let i = Math.max(1, last - 19); i <= last; i += 1) {
    if (bars[i].close > bars[i - 1].close) upVol += bars[i].volume;
    else if (bars[i].close < bars[i - 1].close) downVol += bars[i].volume;
  }
  const upDownVolume = downVol > 0 ? Math.round((upVol / downVol) * 100) / 100 : upVol > 0 ? null : 0;
  let obv = 0;
  let obvThen = 0;
  for (let i = 1; i <= last; i += 1) {
    if (bars[i].close > bars[i - 1].close) obv += bars[i].volume;
    else if (bars[i].close < bars[i - 1].close) obv -= bars[i].volume;
    if (i === Math.max(1, last - 20)) obvThen = obv;
  }
  const obvSlope: -1 | 0 | 1 = obv > obvThen ? 1 : obv < obvThen ? -1 : 0;
  const regime = context.marketRegime ?? marketRegimeOf(benchmark, session, context.slopeAtr ?? WEEKLY_SLOPE_ATR);
  const freshDemand = zoneBook.study.filter((z) => z.side === "demand" && z.touches === 0).length;
  const nearFreshDemand =
    atrNow != null &&
    zoneBook.study.some((z) => z.side === "demand" && z.touches === 0 && close >= z.bottom && close <= z.top + atrNow);
  const nearFreshSupply =
    atrNow != null &&
    zoneBook.study.some((z) => z.side === "supply" && z.touches === 0 && close <= z.top && close >= z.bottom - atrNow);
  let entryDistPct: number | null = null;
  let entryDistAtr: number | null = null;
  let chaseR: number | null = null;
  let entryStatus: ScanRow["entryStatus"] = entry == null ? undefined : "actionable";
  if (entry != null && entry > 0) {
    const distance = Math.abs(close - entry);
    entryDistPct = Math.round((distance / entry) * 10000) / 100;
    entryDistAtr = atrNow != null && atrNow > 0 ? Math.round((distance / atrNow) * 100) / 100 : null;
    if (triggered && risk != null && risk > 0) {
      chaseR = Math.round(((bias === "SHORT" ? entry - close : close - entry) / risk) * 100) / 100;
    }
    if (chaseR != null && chaseR > 0.5) entryStatus = "late";
    else if (entryDistAtr != null && entryDistAtr > 1.5) entryStatus = "far";
  }
  const tp2R = entry != null && tp2 != null && risk != null && risk > 0 ? Math.abs(tp2 - entry) / risk : null;
  const blockers: string[] = [];
  if (bias === "NONE") blockers.push("No weekly bias");
  if (circuitRisk) blockers.push("Stop wider than one circuit");
  if (entry != null && (tp2R == null || tp2R < 2)) blockers.push("TP2 under 2R");
  if (thinTrading) blockers.push("Thin trading");
  if (lockRisk) blockers.push("Recent lower lock");
  if (bias === "LONG" && ema50Now != null && close < ema50Now) blockers.push("Close under EMA 50");
  if (bias === "SHORT" && ema50Now != null && close > ema50Now) blockers.push("Close over EMA 50");
  if (bias === "LONG" && rsiNow != null && rsiNow >= 70) blockers.push("RSI 70 or higher");
  if (bias === "SHORT" && rsiNow != null && rsiNow <= 30) blockers.push("RSI 30 or lower");
  if (entryStatus === "late") blockers.push("Entry is late");
  const suspect = quarantineActive(meta.symbol, bars);
  if (suspect) blockers.push(`Corporate action suspected ${suspect.time} (${suspect.gapPct}%)`);
  const regimePts = bias === "LONG" ? (regime === "strong" ? 10 : regime === "neutral" ? 4 : 0) : bias === "SHORT" ? (regime === "weak" ? 10 : regime === "neutral" ? 4 : 0) : 0;
  const volumePts =
    bias === "NONE"
      ? 0
      : (volV2 != null && volV2 >= 1 ? 5 : 0) +
        ((bias === "LONG" ? (upDownVolume != null && upDownVolume > 1 && obvSlope > 0) : upDownVolume != null && upDownVolume < 1 && obvSlope < 0) ? 5 : 0);
  const adxPts = bias === "LONG" ? (adxNow != null && adxNow >= 20 && diUp ? 5 : 0) : bias === "SHORT" ? (adxNow != null && adxNow >= 20 && diDown ? 5 : 0) : 0;
  let setupPts = 0;
  if (bias === "LONG" && setup === "pullback") {
    setupPts += force0 != null && force0 < 0 ? 10 : 0;
    setupPts += bear0 != null && bear1 != null && bear0 < 0 && bear0 > bear1 ? 10 : 0;
    setupPts += nearFreshDemand ? 10 : 0;
  } else if (bias === "SHORT" && setup === "pullback") {
    setupPts += force0 != null && force0 > 0 ? 10 : 0;
    setupPts += bull0 != null && bull1 != null && bull0 > 0 && bull0 < bull1 ? 10 : 0;
    setupPts += nearFreshSupply ? 10 : 0;
  } else if (bias === "LONG" && setup === "breakout") {
    setupPts += baseBreakout ? 15 : 0;
    setupPts += volV2 != null && volV2 >= 1.5 ? 15 : 0;
  } else if (bias === "SHORT" && setup === "breakout") {
    setupPts += baseBreakdown ? 15 : 0;
    setupPts += volV2 != null && volV2 >= 1.5 ? 15 : 0;
  }
  const contextPts =
    bias === "LONG"
      ? (weeklyV2.slopeUp ? 15 : 0) + (weeklyV2.macdAbove ? 5 : 0) + (weeklyV2.aboveEma ? 5 : 0) + (ema200Last != null && close > ema200Last ? 5 : 0)
      : bias === "SHORT"
        ? (weeklyV2.slopeDown ? 15 : 0) + (weeklyV2.macdBelow ? 5 : 0) + (weeklyV2.belowEma ? 5 : 0) + (ema200Last != null && close < ema200Last ? 5 : 0)
        : 0;
  // Score V2 weights are a starting point, not tuned on a full-sample backtest.
  // Context 30, regime 10, volume and accumulation 10, ADX with DI 5, setup 30.
  // Relative strength (up to 15) is added later by annotateRanks. V1 `score` is already final.
  const scoreV2Base = Math.max(0, Math.min(100, contextPts + regimePts + volumePts + adxPts + setupPts));
  const v2Parts = { context: contextPts, regime: regimePts, volume: volumePts, adx: adxPts, setup: setupPts, rs: 0 };

  const viewFrom = Math.max(0, bars.length - 200);
  const view = bars.slice(viewFrom);
  const firstTime = view[0].time;
  const lastTime = view[view.length - 1].time;
  const chartZones: Zone[] = classicZones.map((z) => ({
    side: z.side,
    bottom: z.bottom,
    top: z.top,
    from: bars[z.index].time < firstTime ? firstTime : bars[z.index].time,
    to: lastTime,
  }));

  const levels: LevelLine[] = [];
  if (classic.entry != null) levels.push({ price: classic.entry, title: "Entry", tone: "accent" });
  if (classic.stop != null) levels.push({ price: classic.stop, title: "SL", tone: "down" });
  if (classic.tp1 != null) levels.push({ price: classic.tp1, title: "TP1", tone: "up" });
  if (classic.tp2 != null) levels.push({ price: classic.tp2, title: "TP2", tone: "up" });
  if (classic.tp3 != null) levels.push({ price: classic.tp3, title: "TP3", tone: "up" });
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
    bias: biasV1,
    biasV2,
    score,
    grade: gradeOf(score),
    impulse,
    weeklyTrend: weeklyV1.trend,
    entry: classic.entry,
    stop: classic.stop,
    tp1: classic.tp1,
    tp2: classic.tp2,
    tp3: classic.tp3,
    risk: classic.risk,
    nextLevel: classic.nextLevel,
    nextLevelLabel: classic.nextLevelLabel,
    rToLevel: classic.rToLevel,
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
    volMultiple: volClassic == null ? null : Math.round(volClassic * 100) / 100,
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
    setup: classic.setup,
    circuitRisk: classic.circuitRisk,
    parts,
    triggered: classic.triggered,
    scoreV2: scoreV2Base,
    scoreV2Base,
    gradeV2: gradeOf(scoreV2Base),
    v2Parts,
    blockers,
    corporateSuspect: suspect ? suspect.time : null,
    marketRegime: regime,
    entryDistPct,
    entryDistAtr,
    chaseR,
    entryStatus,
    thinTrading,
    lockRisk,
    upDownVolume,
    obvSlope,
    weeklyProvisional: provisional.trend,
    freshDemand,
    zoneTouches: zoneBook.study.map((z) => ({
      side: z.side,
      bottom: round2(z.bottom),
      top: round2(z.top),
      touches: z.touches,
      fresh: z.touches === 0,
    })),
  };

  if (context.lite) return { row, chart: null, skip: null };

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
