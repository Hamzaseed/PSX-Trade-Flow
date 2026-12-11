import type { Bar } from "./bars.ts";
import { ema, rsi } from "./scan.ts";

const round2 = (n: number) => Math.round(n * 100) / 100;

export type RsiStatus = "Waiting" | "Long" | "Weak";

export type RsiRead = {
  symbol: string;
  name: string;
  asOf: string;
  price: number;
  change: number;
  changePct: number;
  volume: number;
  ema20: number | null;
  ema62: number | null;
  rsi: number | null;
  stochRsiK: number | null;
  stochRsiD: number | null;
  stochK: number | null;
  stochD: number | null;
  macd: number | null;
  status: RsiStatus;
  watch: number[];
  stop: number | null;
  supply: number[];
  note: string;
  bars: Bar[];
  ema20Line: (number | null)[];
  ema62Line: (number | null)[];
  rsiLine: (number | null)[];
  stochRsiLine: (number | null)[];
  stochRsiDLine: (number | null)[];
  stochKLine: (number | null)[];
  stochDLine: (number | null)[];
  macdLine: (number | null)[];
  macdHist: (number | null)[];
};

function sma(values: (number | null)[], period: number): (number | null)[] {
  const out: (number | null)[] = Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    let sum = 0;
    let ok = true;
    for (let j = i - period + 1; j <= i; j++) {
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

function smaNumbers(values: number[], period: number): (number | null)[] {
  return sma(values, period);
}

/** Stochastic %K length, %K smoothing, %D length. */
export function stochastic(bars: Bar[], kLen = 5, kSmooth = 3, dLen = 21): { k: (number | null)[]; d: (number | null)[] } {
  const raw: (number | null)[] = bars.map((bar, i) => {
    if (i < kLen - 1) return null;
    let high = -Infinity;
    let low = Infinity;
    for (let j = i - kLen + 1; j <= i; j++) {
      high = Math.max(high, bars[j].high);
      low = Math.min(low, bars[j].low);
    }
    if (high === low) return 50;
    return ((bar.close - low) / (high - low)) * 100;
  });
  const k = sma(raw, kSmooth);
  const d = sma(k, dLen);
  return { k, d };
}

/** Stoch RSI 14, 14, 3, 3. */
export function stochRsi(closes: number[]): { k: (number | null)[]; d: (number | null)[] } {
  const base = rsi(closes, 14);
  const raw: (number | null)[] = base.map((value, i) => {
    if (value == null || i < 27) return null;
    let high = -Infinity;
    let low = Infinity;
    for (let j = i - 13; j <= i; j++) {
      const point = base[j];
      if (point == null) return null;
      high = Math.max(high, point);
      low = Math.min(low, point);
    }
    if (high === low) return 50;
    return ((value - low) / (high - low)) * 100;
  });
  const k = sma(raw, 3);
  const d = sma(k, 3);
  return { k, d };
}

/** MACD fast 9, slow 21, signal 5, on close. */
export function macdFast(closes: number[]): { line: (number | null)[]; hist: (number | null)[] } {
  const fast = ema(closes, 9);
  const slow = ema(closes, 21);
  const line: (number | null)[] = closes.map((_, i) => (fast[i] != null && slow[i] != null ? (fast[i] as number) - (slow[i] as number) : null));
  const compact: number[] = [];
  const idx: number[] = [];
  line.forEach((value, i) => {
    if (value != null) {
      compact.push(value);
      idx.push(i);
    }
  });
  const signal = ema(compact, 5);
  const hist: (number | null)[] = Array(closes.length).fill(null);
  signal.forEach((value, j) => {
    if (value == null) return;
    hist[idx[j]] = compact[j] - value;
  });
  return { line, hist };
}

function lastNum(values: (number | null)[]): number | null {
  for (let i = values.length - 1; i >= 0; i--) {
    if (values[i] != null) return values[i];
  }
  return null;
}

function pivots(bars: Bar[], span = 3): { highs: number[]; lows: number[] } {
  const highs: number[] = [];
  const lows: number[] = [];
  for (let i = span; i < bars.length - span; i++) {
    let high = true;
    let low = true;
    for (let j = 1; j <= span; j++) {
      if (bars[i].high <= bars[i - j].high || bars[i].high <= bars[i + j].high) high = false;
      if (bars[i].low >= bars[i - j].low || bars[i].low >= bars[i + j].low) low = false;
    }
    if (high) highs.push(bars[i].high);
    if (low) lows.push(bars[i].low);
  }
  return { highs, lows };
}

function uniqueLevels(values: number[], price: number, side: "below" | "above"): number[] {
  const seen = new Set<string>();
  const out: number[] = [];
  const sorted = [...values].filter((value) => (side === "below" ? value < price - 0.05 : value > price + 0.05)).sort((a, b) => (side === "below" ? b - a : a - b));
  for (const value of sorted) {
    const key = round2(value).toFixed(2);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(round2(value));
    if (out.length === 3) break;
  }
  return out;
}

export function readRsiChart(symbol: string, name: string, bars: Bar[]): RsiRead | null {
  if (bars.length < 70) return null;
  const closes = bars.map((bar) => bar.close);
  const ema20Line = ema(closes, 20);
  const ema62Line = ema(closes, 62);
  const rsiLine = rsi(closes, 14);
  const stochRsiLines = stochRsi(closes);
  const stoch = stochastic(bars, 5, 3, 21);
  const macd = macdFast(closes);
  const price = closes[closes.length - 1];
  const prev = closes[closes.length - 2] ?? price;
  const change = price - prev;
  const ema20 = lastNum(ema20Line);
  const ema62 = lastNum(ema62Line);
  const rsiNow = lastNum(rsiLine);
  const macdNow = lastNum(macd.line);
  const emaThen = ema20Line[Math.max(0, ema20Line.length - 6)] ?? null;
  const stochRsiK = lastNum(stochRsiLines.k);
  const stochRsiD = lastNum(stochRsiLines.d);
  const stochKNow = lastNum(stoch.k);
  const stochDNow = lastNum(stoch.d);
  const histNow = macd.hist[macd.hist.length - 1] ?? null;
  const histPrev = macd.hist[macd.hist.length - 2] ?? null;
  const volAvg = smaNumbers(bars.map((bar) => bar.volume), 20);
  const volNow = bars[bars.length - 1].volume;
  const volBase = lastNum(volAvg) ?? volNow;
  const stacked = ema20 != null && ema62 != null && price > ema20 && price > ema62 && ema20 >= ema62;
  const rising = ema20 != null && emaThen != null && ema20 > emaThen;
  const rsiHealthy = rsiNow != null && rsiNow >= 45 && rsiNow <= 70;
  const stochRsiBull = stochRsiK != null && stochRsiD != null && stochRsiK >= stochRsiD && stochRsiK <= 80;
  const stochBull = stochKNow != null && stochDNow != null && stochKNow >= stochDNow;
  const histUp = histNow != null && histPrev != null && histNow > histPrev;
  const volAlive = volBase <= 0 || volNow >= volBase * 0.8;
  let status: RsiStatus = "Waiting";
  if (stacked && rising && rsiHealthy && stochRsiBull && stochBull && histUp && volAlive) status = "Long";
  else if (ema20 != null && price < ema20 && ema62 != null && price < ema62 && ((rsiNow != null && rsiNow < 45) || (stochRsiK != null && stochRsiD != null && stochRsiK < stochRsiD))) status = "Weak";

  const window = bars.slice(-90);
  const swingHigh = Math.max(...window.map((bar) => bar.high));
  const swingLow = Math.min(...window.map((bar) => bar.low));
  const span = swingHigh - swingLow;
  const { highs, lows } = pivots(window);
  const fib = [0.382, 0.5, 0.618].map((ratio) => swingHigh - span * ratio);
  const watch = uniqueLevels([...lows, ...fib], price, "below");
  const supply = uniqueLevels([swingHigh, ...highs], price, "above");
  const floor = watch.length > 0 ? watch[watch.length - 1] : swingLow;
  const buffer = Math.max(0.1, price * 0.004);
  const stop = round2(Math.min(floor, swingLow) - buffer);

  let note = "EMA 20, EMA 62, RSI, Stoch RSI, Stochastic and the MACD histogram do not agree yet.";
  if (status === "Long") {
    note = volNow > volBase
      ? "Price is above a rising EMA 20 and EMA 62. Stoch RSI and Stochastic are up, the MACD histogram is rising, and volume is above the 20-day average."
      : "Price is above a rising EMA 20 and EMA 62. Stoch RSI and Stochastic are up and the MACD histogram is rising. Volume is ordinary, so this is a pullback, not a breakout.";
  } else if (status === "Weak") note = "Price is under EMA 20 and EMA 62 and momentum is pointed down. Treat supports as watch levels, not a buy.";

  return {
    symbol,
    name,
    asOf: bars[bars.length - 1].time,
    price,
    change,
    changePct: prev !== 0 ? (change / prev) * 100 : 0,
    volume: volNow,
    ema20,
    ema62,
    rsi: rsiNow,
    stochRsiK: lastNum(stochRsiLines.k),
    stochRsiD: lastNum(stochRsiLines.d),
    stochK: lastNum(stoch.k),
    stochD: lastNum(stoch.d),
    macd: macdNow,
    status,
    watch,
    stop: Number.isFinite(stop) ? stop : null,
    supply,
    note,
    bars: bars.slice(-140),
    ema20Line: ema20Line.slice(-140),
    ema62Line: ema62Line.slice(-140),
    rsiLine: rsiLine.slice(-140),
    stochRsiLine: stochRsiLines.k.slice(-140),
    stochRsiDLine: stochRsiLines.d.slice(-140),
    stochKLine: stoch.k.slice(-140),
    stochDLine: stoch.d.slice(-140),
    macdLine: macd.line.slice(-140),
    macdHist: macd.hist.slice(-140),
  };
}

export function formatVolume(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}
