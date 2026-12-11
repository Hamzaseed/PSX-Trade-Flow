export type TapePrint = { time: string; price: number; volume: number };

export type Bar15 = {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Session VWAP at the last print inside this bar. */
  vwap: number | null;
};

export type VwapSlope = "up" | "flat" | "down" | "wait";

export type Read15 = {
  bars: Bar15[];
  price: number | null;
  vwap: number | null;
  /** Past 9:45, so the open noise is over. */
  sessionReady: boolean;
  slope: VwapSlope;
  /** Latest closed bar dipped to VWAP and closed back above it. */
  reclaim: boolean;
  /** That bar traded more than the bar before it. */
  volumeOk: boolean;
  /** All of the long rules are true, and price is still above VWAP. */
  long: boolean;
  /** Null until eight 15-minute bars exist. Then true only when +DI leads -DI. */
  buyersLead: boolean | null;
  plusDI: number | null;
  minusDI: number | null;
  stop: number | null;
  barTime: string | null;
};

const READY_AT = 9 * 60 + 45;
/** VWAP must rise at least this much over about 45 minutes. A flat line is a range day. */
const RISE = 0.0005;

function bucketOf(time: string): string | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || minute > 59) return null;
  const start = Math.floor(minute / 15) * 15;
  return `${String(hour).padStart(2, "0")}:${String(start).padStart(2, "0")}`;
}

export function minuteOf(time: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return hour * 60 + minute;
}

/** Group today's tape into 15-minute bars. Prints must already be in time order. */
export function bars15(prints: TapePrint[]): Bar15[] {
  const bars: Bar15[] = [];
  let traded = 0;
  let volume = 0;
  for (const print of prints) {
    if (!(print.price > 0)) continue;
    const time = bucketOf(print.time);
    if (!time) continue;
    const weight = print.volume > 0 ? print.volume : 1;
    traded += print.price * weight;
    volume += weight;
    const vwap = traded / volume;
    const size = print.volume > 0 ? print.volume : 0;
    const last = bars[bars.length - 1];
    if (!last || last.time !== time) {
      bars.push({ time, open: print.price, high: print.price, low: print.price, close: print.price, volume: size, vwap });
      continue;
    }
    last.high = Math.max(last.high, print.price);
    last.low = Math.min(last.low, print.price);
    last.close = print.price;
    last.volume += size;
    last.vwap = vwap;
  }
  return bars;
}

function slopeOf(bars: Bar15[], index: number): VwapSlope {
  const bar = bars[index];
  const now = minuteOf(bar.time);
  if (now == null || bar.vwap == null) return "wait";
  let earlier: number | null = null;
  for (let i = index - 1; i >= 0; i -= 1) {
    const at = minuteOf(bars[i].time);
    if (at != null && at <= now - 45 && bars[i].vwap != null) {
      earlier = bars[i].vwap;
      break;
    }
  }
  if (earlier == null || !(earlier > 0)) return "wait";
  const change = bar.vwap / earlier - 1;
  if (change > RISE) return "up";
  if (change < -RISE) return "down";
  return "flat";
}

/** +DI and -DI on the 15-minute bars. Period 8 so one PSX session can fill them. This is not the daily ADX. */
export function directional(bars: Bar15[], period = 8): { plus: (number | null)[]; minus: (number | null)[] } {
  const plus: (number | null)[] = bars.map(() => null);
  const minus: (number | null)[] = bars.map(() => null);
  if (bars.length <= period) return { plus, minus };
  const tr: number[] = [];
  const plusDM: number[] = [];
  const minusDM: number[] = [];
  for (let i = 1; i < bars.length; i += 1) {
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
  for (let i = 0; i < period; i += 1) {
    trS += tr[i];
    plusS += plusDM[i];
    minusS += minusDM[i];
  }
  const write = (barIndex: number) => {
    plus[barIndex] = trS === 0 ? 0 : (100 * plusS) / trS;
    minus[barIndex] = trS === 0 ? 0 : (100 * minusS) / trS;
  };
  write(period);
  for (let i = period; i < tr.length; i += 1) {
    trS = trS - trS / period + tr[i];
    plusS = plusS - plusS / period + plusDM[i];
    minusS = minusS - minusS / period + minusDM[i];
    write(i + 1);
  }
  return { plus, minus };
}

/**
 * Intraday long on the 15-minute tape.
 * After 9:45, VWAP must be rising, the latest closed bar must dip to VWAP and close back above it,
 * and that bar must trade more than the previous one. Stop is that bar's low.
 * `nowMinute` is Karachi minutes from midnight. Without it, only a bar that already has a later bar counts as closed.
 */
export function read15(prints: TapePrint[], livePrice?: number | null, nowMinute?: number | null): Read15 {
  const bars = bars15(prints);
  const vwap = bars.length > 0 ? bars[bars.length - 1].vwap : null;
  const lastPrint = [...prints].reverse().find((print) => print.price > 0);
  const price = livePrice != null && livePrice > 0 ? livePrice : (lastPrint?.price ?? null);
  const clock = nowMinute ?? (lastPrint ? minuteOf(lastPrint.time) : null);
  const sessionReady = clock != null && clock >= READY_AT;
  const closed = bars.filter((bar) => {
    const start = minuteOf(bar.time);
    return start != null && clock != null && start + 15 <= clock;
  });
  const bar = [...closed].reverse().find((item) => {
    const start = minuteOf(item.time);
    return start != null && start >= READY_AT;
  });
  const index = bar ? bars.indexOf(bar) : -1;
  const prev = index > 0 ? bars[index - 1] : null;
  const slope = index >= 0 ? slopeOf(bars, index) : "wait";
  const reclaim = bar != null && bar.vwap != null && bar.low <= bar.vwap * 1.0015 && bar.close > bar.vwap;
  const volumeOk = bar != null && prev != null && bar.volume > prev.volume;
  const lines = directional(bars);
  const plusDI = index >= 0 ? lines.plus[index] : null;
  const minusDI = index >= 0 ? lines.minus[index] : null;
  const buyersLead = plusDI == null || minusDI == null ? null : plusDI > minusDI;
  const long = sessionReady && slope === "up" && reclaim && volumeOk && buyersLead !== false && price != null && vwap != null && price > vwap;
  return {
    bars,
    price,
    vwap,
    sessionReady,
    slope,
    reclaim,
    volumeOk,
    long,
    buyersLead,
    plusDI,
    minusDI,
    stop: long && bar ? bar.low : null,
    barTime: bar?.time ?? null,
  };
}
