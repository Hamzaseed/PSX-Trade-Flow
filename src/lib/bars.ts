import { ymdFromUnix } from "./time.ts";

export type Bar = {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

/**
 * PSX EOD rows are [timestamp, close, volume, open], newest first.
 * High/low are used when the feed includes them; otherwise they are estimated.
 */
export function normalizeEod(data: unknown, session: string): Bar[] {
  if (!Array.isArray(data)) return [];
  const byTime = new Map<string, Bar>();
  for (const row of data) {
    if (!Array.isArray(row) || row.length < 4) continue;
    const ts = Number(row[0]);
    const close = Number(row[1]);
    const volume = Number(row[2]);
    const open = Number(row[3]);
    if (!Number.isFinite(ts) || !Number.isFinite(close) || !Number.isFinite(open)) continue;
    const time = ymdFromUnix(ts);
    if (time > session) continue;
    let high = Number(row[4]);
    let low = Number(row[5]);
    const hasRange = Number.isFinite(high) && Number.isFinite(low) && high >= low;
    if (!hasRange) {
      high = Math.max(open, close);
      low = Math.min(open, close);
    }
    byTime.set(time, {
      time,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
    });
  }
  return [...byTime.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
}

/** Keep a bounded history so weekly MACD is stable without shipping a decade of bars. */
export function trimBars(bars: Bar[], max = 780): Bar[] {
  if (bars.length <= max) return bars;
  return bars.slice(bars.length - max);
}
