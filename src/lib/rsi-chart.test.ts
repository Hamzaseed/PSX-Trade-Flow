import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Bar } from "./bars.ts";
import { ema } from "./scan.ts";
import { macdFast, readRsiChart, stochastic, stochRsi } from "./rsi-chart.ts";

function bars(closes: number[]): Bar[] {
  return closes.map((close, i) => ({
    time: `2026-06-${String((i % 28) + 1).padStart(2, "0")}`,
    open: close - 0.4,
    high: close + 1,
    low: close - 1,
    close,
    volume: 1000 + i * 10,
  }));
}

describe("rsi chart", () => {
  it("keeps stochastic inside 0 to 100 and puts the stop under the watch zone", () => {
    const closes = Array.from({ length: 90 }, (_, i) => 100 + Math.sin(i / 4) * 6 + i * 0.15);
    const series = bars(closes);
    const stoch = stochastic(series);
    const lastK = stoch.k.filter((n): n is number => n != null).at(-1);
    assert.ok(lastK != null && lastK >= 0 && lastK <= 100);
    const read = readRsiChart("NML", "Nishat Mills", series);
    assert.ok(read);
    assert.ok(read.rsi != null);
    for (const level of read.watch) assert.ok(level < read.price);
    if (read.stop != null && read.watch.length > 0) assert.ok(read.stop < read.watch[read.watch.length - 1]);
    const macd = macdFast(closes);
    const fast = ema(closes, 9);
    const slow = ema(closes, 21);
    const last = closes.length - 1;
    assert.ok(fast[last] != null && slow[last] != null && macd.line[last] != null);
    assert.equal(macd.line[last], (fast[last] as number) - (slow[last] as number));
    const stochR = stochRsi(closes);
    assert.ok(stochR.k[last] != null && stochR.d[last] != null);
    assert.ok(read.ema20 != null && read.ema62 != null && read.rsi != null);
  });
});
