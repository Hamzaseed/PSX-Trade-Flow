import type { Bar } from "./bars.ts";
import { circuitFor, circuitPctLabel, tick } from "./circuit.ts";
import { ema } from "./scan.ts";
import { addDays, weekFriday, weekdayIndex } from "./time.ts";

export type ElderImpulse = "green" | "blue" | "red";

export type ElderRead = {
  symbol: string;
  name: string;
  asOf: string;
  close: number;
  weeklyImpulse: ElderImpulse;
  dailyImpulse: ElderImpulse;
  weeklyEmaRising: boolean;
  weeklyHistRising: boolean;
  aboveWeeklyEma: boolean;
  tideUp: boolean;
  force2: number | null;
  dipped: boolean;
  turned: boolean;
  dailyRed: boolean;
  entry: number | null;
  stop: number | null;
  target: number | null;
  riskPct: number | null;
  triggered: boolean;
  atCap: boolean;
  liquid: boolean;
  room: boolean;
  long: boolean;
  reasons: string[];
};

function lastNum(values: (number | null)[], index: number): number | null {
  const value = values[index];
  return value == null ? null : value;
}

function macdHist(values: number[]): (number | null)[] {
  const fast = ema(values, 12);
  const slow = ema(values, 26);
  const line = values.map((_, i) => (fast[i] == null || slow[i] == null ? null : (fast[i] as number) - (slow[i] as number)));
  const start = line.findIndex((value) => value != null);
  const hist: (number | null)[] = Array(values.length).fill(null);
  if (start < 0) return hist;
  const signal = ema(
    line.slice(start).map((value) => value ?? 0),
    9,
  );
  for (let i = 0; i < signal.length; i += 1) {
    const macd = line[start + i];
    const sig = signal[i];
    if (macd != null && sig != null) hist[start + i] = macd - sig;
  }
  return hist;
}

function impulseAt(emaLine: (number | null)[], hist: (number | null)[], index: number): ElderImpulse {
  const emaNow = lastNum(emaLine, index);
  const emaPrev = lastNum(emaLine, index - 1);
  const histNow = lastNum(hist, index);
  const histPrev = lastNum(hist, index - 1);
  if (emaNow == null || emaPrev == null || histNow == null || histPrev == null) return "blue";
  if (emaNow > emaPrev && histNow > histPrev) return "green";
  if (emaNow < emaPrev && histNow < histPrev) return "red";
  return "blue";
}

function weeklyBars(bars: Bar[]): Bar[] {
  const weeks = new Map<string, Bar>();
  for (const bar of bars) {
    const key = weekFriday(bar.time);
    const week = weeks.get(key);
    if (!week) {
      weeks.set(key, { ...bar, time: key });
      continue;
    }
    week.high = Math.max(week.high, bar.high);
    week.low = Math.min(week.low, bar.low);
    week.close = bar.close;
    week.volume += bar.volume;
  }
  return [...weeks.values()].filter((week, _index, all) => {
    const lastDaily = bars[bars.length - 1]?.time;
    if (!lastDaily || week !== all[all.length - 1]) return true;
    return week.time <= lastDaily;
  });
}

/** Alexander Elder's daily swing screen: weekly tide, daily pullback, buy stop above yesterday's high. */
export function readElder(symbol: string, name: string, bars: Bar[]): ElderRead | null {
  if (bars.length < 140) return null;
  const weeks = weeklyBars(bars);
  if (weeks.length < 40) return null;
  const wClose = weeks.map((bar) => bar.close);
  const wEma = ema(wClose, 13);
  const wHist = macdHist(wClose);
  const wLast = weeks.length - 1;
  const weeklyEmaNow = lastNum(wEma, wLast);
  const weeklyEmaPrev = lastNum(wEma, wLast - 1);
  const weeklyHistNow = lastNum(wHist, wLast);
  const weeklyHistPrev = lastNum(wHist, wLast - 1);
  if (weeklyEmaNow == null || weeklyEmaPrev == null || weeklyHistNow == null || weeklyHistPrev == null) return null;

  const closes = bars.map((bar) => bar.close);
  const dEma = ema(closes, 13);
  const dHist = macdHist(closes);
  const last = bars.length - 1;
  const prev = bars[last - 1];
  const bar = bars[last];
  if (!prev) return null;
  const forceRaw = closes.map((close, i) => (i === 0 ? 0 : (close - closes[i - 1]!) * bars[i]!.volume));
  const force2 = ema(forceRaw, 2);
  const forceNow = lastNum(force2, last);
  const forcePrev = lastNum(force2, last - 1);
  const dipped = [1, 2, 3, 4, 5].some((back) => {
    const value = lastNum(force2, last - back);
    return value != null && value < 0;
  });
  const weeklyEmaRising = weeklyEmaNow > weeklyEmaPrev;
  const weeklyHistRising = weeklyHistNow > weeklyHistPrev;
  const aboveWeeklyEma = bar.close > weeklyEmaNow;
  const weeklyImpulse = impulseAt(wEma, wHist, wLast);
  const dailyImpulse = impulseAt(dEma, dHist, last);
  const dailyEma = lastNum(dEma, last);
  const tideUp = weeklyEmaRising && weeklyHistRising && weeklyImpulse !== "red" && aboveWeeklyEma;
  const dailyRed = dailyImpulse === "red";
  const turned = forceNow != null && forceNow > 0 && (bar.close >= prev.high || (forcePrev != null && forcePrev < 0));
  const width = prev.close > 0 ? circuitFor(bar.time, prev.close) : 0;
  const slack = Math.max(0.01, prev.close * 0.001);
  const atCap = width > 0 && bar.close >= prev.close + width - slack && bar.close >= bar.high - 0.009;
  const step = tick(bar.close);
  const entry = Math.round((bar.high + step) * 100) / 100;
  let swing = bar.low;
  for (let i = Math.max(0, last - 4); i <= last; i += 1) swing = Math.min(swing, bars[i]!.low);
  const stop = Math.round((swing - step) * 100) / 100;
  const risk = entry - stop;
  const riskPct = entry > 0 ? (risk / entry) * 100 : null;
  const next = nextSession(bar.time);
  const cap = Math.round((bar.close + circuitFor(next, bar.close)) * 100) / 100;
  const room = risk > 0 && cap - entry >= risk;
  let vol = 0;
  let traded = 0;
  for (let i = Math.max(0, last - 19); i <= last; i += 1) {
    vol += bars[i]!.volume;
    traded += bars[i]!.close * bars[i]!.volume;
  }
  const days = Math.min(20, last + 1);
  const avgVol = vol / days;
  const avgValue = traded / days;
  const liquid = avgValue >= 3_000_000 || avgVol >= 100_000;
  const extended = dailyEma != null && bar.close > dailyEma * 1.12;
  const triggered = bar.close >= prev.high;
  const long = tideUp && !dailyRed && dipped && turned && !atCap && !extended && liquid && room && stop < entry;
  const reasons: string[] = [];
  reasons.push(tideUp ? "Weekly tide is up." : weeklyEmaRising ? "Weekly EMA is rising, but the tide is not confirmed." : "Weekly EMA 13 is still falling.");
  if (!aboveWeeklyEma) reasons.push("Price is still under the weekly EMA 13.");
  if (!weeklyHistRising) reasons.push("Weekly MACD histogram is not rising.");
  reasons.push(weeklyImpulse === "red" ? "Weekly impulse is red, so a new long is banned." : `Weekly impulse is ${weeklyImpulse}.`);
  reasons.push(dailyRed ? "Daily impulse is red, so a new buy is banned." : `Daily impulse is ${dailyImpulse}.`);
  reasons.push(dipped ? "Force Index dipped below zero, so there was a pullback." : "Force Index has not dipped below zero.");
  reasons.push(turned ? `Next buy stop is ${entry.toFixed(2)}, one tick above today's high.` : "The daily turn has not started.");
  if (atCap) reasons.push("The close is on the upper circuit, so there is no fresh long left.");
  if (extended) reasons.push("Price is too far above the daily EMA 13 for a pullback entry.");
  if (!liquid) reasons.push("20-day traded value is too thin for a PSX swing fill.");
  if (!room) reasons.push(`The stop is wider than the room left under the next ${circuitPctLabel(next)} circuit.`);
  return {
    symbol,
    name,
    asOf: bar.time,
    close: bar.close,
    weeklyImpulse,
    dailyImpulse,
    weeklyEmaRising,
    weeklyHistRising,
    aboveWeeklyEma,
    tideUp,
    force2: forceNow,
    dipped,
    turned,
    dailyRed,
    entry,
    stop: stop < entry ? stop : null,
    target: cap,
    riskPct,
    triggered,
    atCap,
    liquid,
    room,
    long,
    reasons,
  };
}

function nextSession(ymd: string): string {
  let day = addDays(ymd, 1);
  while (weekdayIndex(day) === 0 || weekdayIndex(day) === 6) day = addDays(day, 1);
  return day;
}

export function rankElderLongs(items: { symbol: string; name: string; bars: Bar[] }[]) {
  const reads = items
    .map((item) => readElder(item.symbol, item.name, item.bars))
    .filter((read): read is ElderRead => read?.long === true);
  reads.sort((a, b) => (a.riskPct ?? 99) - (b.riskPct ?? 99) || a.symbol.localeCompare(b.symbol));
  return reads.slice(0, 20);
}
