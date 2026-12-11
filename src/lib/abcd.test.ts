import assert from "node:assert/strict";
import test from "node:test";
import type { Bar } from "./bars.ts";
import { rankAbcd, readAbcd } from "./abcd.ts";

function barsFrom(lows: number[], highs: number[]): Bar[] {
  return lows.map((low, index) => ({
    time: `2026-01-${String((index % 28) + 1).padStart(2, "0")}`,
    open: (low + highs[index]) / 2,
    high: highs[index],
    low,
    close: (low + highs[index]) / 2,
    volume: 1000,
  }));
}

test("major swing finds A B C and the 1.2 extension", () => {
  const n = 120;
  const lows = Array.from({ length: n }, () => 70);
  const highs = Array.from({ length: n }, () => 72);
  lows[20] = 16.6;
  highs[20] = 20;
  highs[50] = 96.5;
  lows[50] = 90;
  lows[90] = 55.18;
  highs[90] = 58;
  const read = readAbcd("TEST", "Swing", barsFrom(lows, highs));
  assert.ok(read);
  assert.equal(read.valid, true);
  assert.equal(read.points.map((point) => point.price).join(","), "16.6,96.5,55.18");
  assert.ok(Math.abs((read.dPrice ?? 0) - 151.06) < 0.05);
  assert.equal(read.targets.find((item) => item.name === "TP5")?.price, 96.5);
  assert.ok(Math.abs((read.targets.find((item) => item.name === "TP4")?.price ?? 0) - 77.64) < 0.02);
  assert.equal(read.targets.some((item) => item.name === "TP1"), false);
});

test("a tied low after B is not a confirmed C", () => {
  const n = 80;
  const lows = Array.from({ length: n }, () => 40);
  const highs = Array.from({ length: n }, () => 42);
  lows[15] = 10;
  highs[15] = 12;
  highs[40] = 50;
  lows[40] = 28;
  lows[55] = 18;
  lows[57] = 18;
  const read = readAbcd("TEST", "Tie", barsFrom(lows, highs));
  assert.ok(read);
  assert.equal(read.valid, false);
  assert.equal(read.state, "No confirmed major ABC");
  assert.equal(read.reason, "No confirmed pivot low after B, so C is not drawn.");
});

test("the scan list keeps only confirmed setups", () => {
  const n = 120;
  const lows = Array.from({ length: n }, () => 70);
  const highs = Array.from({ length: n }, () => 72);
  lows[20] = 16.6;
  highs[20] = 20;
  highs[50] = 96.5;
  lows[50] = 90;
  lows[90] = 55.18;
  highs[90] = 58;
  const flat = barsFrom(Array.from({ length: n }, () => 20), Array.from({ length: n }, () => 21));
  const listed = rankAbcd([
    { symbol: "FLAT", name: "Flat", bars: flat },
    { symbol: "SWING", name: "Swing", bars: barsFrom(lows, highs) },
  ]);
  assert.deepEqual(listed.map((item) => item.symbol), ["SWING"]);
});
