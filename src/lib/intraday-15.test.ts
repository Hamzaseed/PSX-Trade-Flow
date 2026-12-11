import assert from "node:assert/strict";
import test from "node:test";
import { bars15, directional, read15 } from "./intraday-15.ts";

test("15-minute bars keep the open and the last price", () => {
  const bars = bars15([
    { time: "09:31", price: 100, volume: 10 },
    { time: "09:40", price: 110, volume: 5 },
    { time: "09:44", price: 90, volume: 5 },
    { time: "09:46", price: 120, volume: 20 },
  ]);
  assert.equal(bars.length, 2);
  assert.equal(bars[0].time, "09:30");
  assert.equal(bars[0].open, 100);
  assert.equal(bars[0].close, 90);
  assert.equal(bars[0].volume, 20);
  assert.equal(bars[1].time, "09:45");
  assert.equal(bars[1].close, 120);
});

function at(minute: number, price: number, volume: number) {
  return { time: `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`, price, volume };
}

test("a rising VWAP reclaim with higher volume is a long", () => {
  const prints = [];
  for (let step = 0; step < 4; step += 1) {
    const start = 9 * 60 + 15 + step * 15;
    prints.push(at(start, 100 + step, 100));
    prints.push(at(start + 10, 101 + step, 100));
  }
  const dip = 9 * 60 + 15 + 4 * 15;
  prints.push(at(dip, 103, 50));
  prints.push(at(dip + 8, 100.2, 80));
  prints.push(at(dip + 12, 106, 120));
  const read = read15(prints, 106, dip + 20);
  assert.equal(read.sessionReady, true);
  assert.equal(read.slope, "up");
  assert.equal(read.reclaim, true);
  assert.equal(read.volumeOk, true);
  assert.equal(read.long, true);
  assert.equal(read.stop != null && read.stop < 106, true);
});

test("a flat VWAP and a weak volume bar are not longs", () => {
  const prints = [];
  for (let step = 0; step < 6; step += 1) {
    const start = 9 * 60 + 15 + step * 15;
    prints.push(at(start, 100, 40));
    prints.push(at(start + 5, 99.5, 20));
    prints.push(at(start + 12, 100.4, 20));
  }
  const read = read15(prints, 100.4, 11 * 60);
  assert.equal(read.long, false);
  assert.equal(read.slope === "up", false);
});

test("before 9:45 there is no long", () => {
  const prints = [at(9 * 60 + 16, 100, 10), at(9 * 60 + 30, 101, 50)];
  const read = read15(prints, 101, 9 * 60 + 40);
  assert.equal(read.sessionReady, false);
  assert.equal(read.long, false);
});

test("+DI leads on a rise and -DI leads on a fall", () => {
  const rising = [];
  const falling = [];
  for (let step = 0; step < 12; step += 1) {
    const start = 10 * 60 + step * 15;
    rising.push(at(start, 100 + step * 2, 30), at(start + 10, 101 + step * 2, 30));
    falling.push(at(start, 100 - step * 2, 30), at(start + 10, 99 - step * 2, 30));
  }
  const up = directional(bars15(rising));
  const down = directional(bars15(falling));
  const last = up.plus.length - 1;
  assert.equal((up.plus[last] ?? 0) > (up.minus[last] ?? 0), true);
  assert.equal((down.minus[last] ?? 0) > (down.plus[last] ?? 0), true);
});

