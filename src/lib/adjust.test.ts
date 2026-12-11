import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { adjustBars, CORPORATE_ACTIONS, flagCorporateGaps, quarantineActive, suspectGaps } from "./adjust.ts";
import { ema, recentLowerLock } from "./scan.ts";
import type { Bar } from "./bars.ts";

function bar(time: string, close: number, volume = 100): Bar {
  return { time, open: close, high: close, low: close, close, volume };
}

describe("corporate action layer", () => {
  it("keeps the json and the loaded list on the same verified rows", () => {
    const disk = JSON.parse(readFileSync(new URL("./corporate-actions.json", import.meta.url), "utf8")) as unknown[];
    assert.equal(disk.length, CORPORATE_ACTIONS.length);
    assert.deepEqual(
      disk.map((row) => (row as { symbol: string; exDate: string; ratio: number }).symbol + (row as { exDate: string }).exDate),
      CORPORATE_ACTIONS.map((row) => row.symbol + row.exDate),
    );
  });

  it("divides pre-ex prices and multiplies volume without touching the raw bars", () => {
    const raw = [bar("2025-05-30", 544.1, 10), bar("2025-06-02", 108.82, 50)];
    const adjusted = adjustBars(raw, "SYS");
    assert.equal(raw[0].close, 544.1);
    assert.equal(raw[0].volume, 10);
    assert.equal(adjusted[0].close, 544.1 / 5);
    assert.equal(adjusted[0].volume, 50);
    assert.equal(adjusted[1].close, 108.82);
    assert.equal(adjusted[1].volume, 50);
    assert.notEqual(adjusted, raw);
  });

  it("stacks an older action under a later one", () => {
    const raw = [bar("2020-01-01", 115), bar("2021-09-09", 100)];
    const adjusted = adjustBars(raw, "MEBL");
    assert.ok(Math.abs(adjusted[0].close - 115 / 1.15) < 1e-9);
    assert.equal(adjusted[1].close, 100);
  });

  it("flags a clean 5-for-1 gap and does not apply a gap that is not in the json", () => {
    const raw = [bar("2025-05-30", 500, 10), bar("2025-06-02", 100, 10)];
    const flags = flagCorporateGaps("ZZZ", raw);
    assert.equal(flags.length, 1);
    assert.equal(flags[0]?.matchedRatio, 5);
    assert.equal(flags[0]?.verified, false);
    const unchanged = adjustBars(raw, "ZZZ");
    assert.equal(unchanged[0].close, 500);
    assert.equal(unchanged, raw);
  });

  it("does not flag a cash-sized gap that misses a clean ratio", () => {
    const raw = [bar("2022-10-10", 79.03), bar("2022-10-11", 65)];
    const flags = flagCorporateGaps("HUBC", raw);
    assert.equal(flags.length, 0);
    assert.equal(adjustBars(raw, "HUBC")[0].close, 79.03);
  });

  it("joins the SYS 5-for-1 print so EMA 200 does not see an 80% hole", () => {
    const raw: Bar[] = [];
    for (let i = 0; i < 210; i += 1) {
      const close = 500 + i;
      raw.push(bar(`2024-${String(Math.floor(i / 28) + 1).padStart(2, "0")}-${String((i % 27) + 1).padStart(2, "0")}`, close, 1000));
    }
    raw.push(bar("2025-05-30", 544.1, 1000));
    raw.push(bar("2025-06-02", 108.82, 5000));
    const adjusted = adjustBars(raw, "SYS");
    const last = adjusted.length - 1;
    const gap = (adjusted[last].open - adjusted[last - 1].close) / adjusted[last - 1].close;
    assert.ok(Math.abs(gap) < 0.001);
    const series = ema(adjusted.map((row) => row.close), 200);
    const prev = series[last - 1];
    const now = series[last];
    assert.ok(prev != null && now != null);
    assert.ok(Math.abs((now - prev) / prev) < 0.02);
  });

  it("does not call a verified split print a lower lock", () => {
    const bars = [bar("2025-05-30", 544.1), bar("2025-06-02", 103.4)];
    assert.equal(recentLowerLock("SYS", bars), false);
    assert.equal(recentLowerLock("ZZZ", bars), true);
  });

  it("halves SYS before the 2022 100% bonus and still applies the later 5-for-1", () => {
    const raw = [bar("2022-03-30", 717.72), bar("2022-03-31", 380), bar("2025-05-30", 544.1)];
    const adjusted = adjustBars(raw, "SYS");
    assert.ok(Math.abs(adjusted[0].close - 717.72 / 2 / 5) < 1e-9);
    assert.equal(adjusted[1].close, 380 / 5);
    assert.equal(adjusted[2].close, 544.1 / 5);
  });

  it("quarantines an unverified circuit gap for 250 sessions and then releases it", () => {
    const bars: Bar[] = [bar("2020-01-01", 100, 1000)];
    for (let i = 0; i < 260; i += 1) {
      const close = i === 0 ? 80 : 80;
      bars.push(bar(`2020-01-${String(i + 2).padStart(2, "0")}`, close, 1000));
    }
    bars[1] = bar(bars[1].time, 80, 1000);
    const flagged = suspectGaps("ZZZ", bars.slice(0, 2));
    assert.equal(flagged[0]?.kind, "bonus");
    assert.equal(quarantineActive("ZZZ", bars.slice(0, 200))?.time, bars[1].time);
    assert.equal(quarantineActive("ZZZ", bars), null);
    assert.equal(quarantineActive("SYS", [bar("2022-03-30", 717.72), bar("2022-03-31", 380)]), null);
  });
});
