import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeEod } from "./bars.ts";
import { adx, adxFull, annotateRanks, evaluateSymbol, gapEvents, gradeOf, marketRegimeOf, recentLowerLock, sumParts, weeklySlopeFlags, WEEKLY_SLOPE_ATR, type ScanRow, type ScorePart } from "./scan.ts";
import { DEFAULT_SETTINGS } from "./settings.ts";
import { addDays, autoScanDue, confirmedSessionDate, scanCatchupDue, scanWindowDate, weekFriday, weekdayIndex } from "./time.ts";
import { rankTopLong } from "./top5.ts";
import type { Bar } from "./bars.ts";

function weekdaysEnding(end: string, count: number): string[] {
  const days: string[] = [];
  let ymd = end;
  while (days.length < count) {
    if (weekdayIndex(ymd) !== 0 && weekdayIndex(ymd) !== 6) days.push(ymd);
    ymd = addDays(ymd, -1);
  }
  return days.reverse();
}

describe("session clock", () => {
  it("drops the live day before 17:00 Karachi and skips weekends", () => {
    assert.equal(confirmedSessionDate(new Date("2026-10-21T11:00:00Z")), "2026-10-20");
    assert.equal(confirmedSessionDate(new Date("2026-10-21T12:30:00Z")), "2026-10-21");
    assert.equal(confirmedSessionDate(new Date("2026-10-24T15:00:00Z")), "2026-10-23");
    assert.equal(confirmedSessionDate(new Date("2026-10-19T04:00:00Z")), "2026-10-16");
    assert.equal(confirmedSessionDate(new Date("2026-11-27T12:00:00Z")), "2026-11-26");
    assert.equal(confirmedSessionDate(new Date("2026-11-27T12:30:00Z")), "2026-11-27");
  });

  it("anchors weeks on Friday", () => {
    assert.equal(weekFriday("2026-10-21"), "2026-10-23");
    assert.equal(weekFriday("2026-10-23"), "2026-10-23");
    assert.equal(weekFriday("2026-10-19"), "2026-10-23");
  });

  it("allows one rescan only after 17:00, never during the live session", () => {
    assert.equal(autoScanDue(new Date("2026-10-21T06:00:00Z")), false);
    assert.equal(autoScanDue(new Date("2026-10-21T10:29:00Z")), false);
    assert.equal(autoScanDue(new Date("2026-10-21T11:00:00Z")), false);
    assert.equal(autoScanDue(new Date("2026-10-21T12:30:00Z")), true);
    assert.equal(autoScanDue(new Date("2026-10-24T05:00:00Z")), false);
    assert.equal(autoScanDue(new Date("2026-10-24T15:00:00Z")), true);
  });

  it("keeps a 17:00 scan valid until the next date's 17:00", () => {
    assert.equal(scanWindowDate(new Date("2026-11-02T05:42:00Z")), "2026-11-01");
    assert.equal(scanWindowDate(new Date("2026-11-02T13:00:00Z")), "2026-11-02");
    assert.equal(scanWindowDate(new Date("2026-11-03T05:00:00Z")), "2026-11-02");
    assert.equal(scanWindowDate(new Date("2026-11-03T12:00:00Z")), "2026-11-03");
  });

  it("catches a missed 17:00 scan the next time the app opens", () => {
    const fridayMorning = new Date("2026-11-13T05:10:00Z");
    assert.equal(scanWindowDate(fridayMorning), "2026-11-12");
    assert.equal(scanCatchupDue("2026-11-11", fridayMorning), true);
    assert.equal(scanCatchupDue("2026-11-12", fridayMorning), false);
    const fridayEvening = new Date("2026-11-13T13:00:00Z");
    assert.equal(scanCatchupDue("2026-11-12", fridayEvening), true);
  });
});

describe("eod normalize", () => {
  it("estimates high and low and drops an unconfirmed bar", () => {
    const bars = normalizeEod(
      [
        [1792580400, 110, 1000, 100],
        [1792494000, 100, 900, 90],
      ],
      "2026-10-20",
    );
    assert.equal(bars.length, 1);
    assert.equal(bars[0].time, "2026-10-20");
    assert.equal(bars[0].high, 100);
    assert.equal(bars[0].low, 90);
    assert.equal(bars[0].close, 100);
    assert.equal(bars[0].open, 90);
  });
});

describe("grades", () => {
  it("cuts at 75, 60 and 45", () => {
    assert.equal(gradeOf(75), "A");
    assert.equal(gradeOf(74), "B");
    assert.equal(gradeOf(60), "B");
    assert.equal(gradeOf(59), "C");
    assert.equal(gradeOf(45), "C");
    assert.equal(gradeOf(44), "D");
  });

  it("sums parts", () => {
    const parts: ScorePart[] = [
      { id: "a", label: "a", points: 20, max: 20 },
      { id: "b", label: "b", points: 5, max: 15 },
    ];
    assert.equal(sumParts(parts), 25);
  });
});

describe("evaluateSymbol", () => {
  const days = weekdaysEnding("2026-10-21", 320);

  it("skips short history and illiquid names", () => {
    const few = days.slice(0, 40).map((time, i) => ({
      time,
      open: 10,
      high: 11,
      low: 10,
      close: 10.5,
      volume: 500_000,
    }));
    const short = evaluateSymbol(
      { symbol: "TEST", name: "Test", sector: "Cement" },
      few,
      DEFAULT_SETTINGS,
      "2026-10-21",
    );
    assert.match(short.skip ?? "", /daily bars/);

    const thin = days.map((time, i) => ({
      time,
      open: 20 + i * 0.05,
      high: 20 + i * 0.05,
      low: 20 + i * 0.04,
      close: 20 + i * 0.05,
      volume: 1_000,
    }));
    const illiquid = evaluateSymbol(
      { symbol: "THIN", name: "Thin", sector: "Cement" },
      thin,
      { ...DEFAULT_SETTINGS, minAvgVolume: 100_000, minPrice: 1 },
      "2026-10-21",
    );
    assert.match(illiquid.skip ?? "", /Illiquid/);
  });

  it("scores a liquid trend without throwing and prices the stop from yesterday", () => {
    const bars = days.map((time, i) => {
      const close = 50 + i * 0.15;
      const open = close - 0.4;
      return { time, open, high: close, low: open, close, volume: 250_000 };
    });
    const result = evaluateSymbol(
      { symbol: "UP", name: "Uptrend", sector: "Cement" },
      bars,
      DEFAULT_SETTINGS,
      "2026-10-21",
    );
    if (result.row) {
      assert.equal(result.row.score <= sumParts(result.row.parts), true);
      assert.equal(result.row.grade, gradeOf(result.row.score));
      if (result.row.bias !== "NONE") assert.equal(result.row.parts.length, 10);
      assert.ok(result.row.score >= 0 && result.row.score <= 100);
      assert.ok(result.chart);
      if (result.row.entry != null) {
        const yHigh = bars[bars.length - 2].high;
        if (result.row.bias === "LONG") assert.equal(result.row.entry, Math.round((yHigh + 0.01) * 100) / 100);
        assert.ok(result.row.shares > 0);
        assert.ok(result.row.positionValue <= DEFAULT_SETTINGS.capital + 1);
      }
    } else {
      assert.ok(result.skip);
    }
  });
});

describe("top 10 long match", () => {
  it("keeps a long name even when the live print is down", () => {
    const bars: Bar[] = [];
    let price = 80;
    for (let i = 0; i < 80; i += 1) {
      price += 0.5;
      const day = String((i % 27) + 1).padStart(2, "0");
      const month = i < 27 ? "01" : i < 54 ? "02" : "03";
      bars.push({
        time: `2026-${month}-${day}`,
        open: price - 0.2,
        high: price + 0.4,
        low: price - 0.5,
        close: price,
        volume: 200_000,
      });
    }
    const falling = bars.map((bar, i) => ({ ...bar, open: 200 - i, high: 201 - i, low: 198 - i, close: 199 - i }));
    const row = (symbol: string, bias: string, score: number) => ({
      symbol,
      name: symbol,
      sector: "Test",
      close: 100,
      bias,
      score,
    });
    const picks = rankTopLong(
      [row("UP", "LONG", 80), row("ALSO", "LONG", 70), row("DOWN", "SHORT", 90), row("FADE", "LONG", 88)],
      [
        { symbol: "UP", bars },
        { symbol: "ALSO", bars },
        { symbol: "DOWN", bars },
        { symbol: "FADE", bars: falling },
      ],
      [
        { symbol: "UP", price: bars[bars.length - 1]!.close, changePct: 1.2 },
        { symbol: "ALSO", price: bars[bars.length - 1]!.close, changePct: -0.4 },
        { symbol: "FADE", price: 50, changePct: 2 },
      ],
    );
    assert.equal(picks.some((pick) => pick.symbol === "DOWN"), false);
    assert.equal(picks.some((pick) => pick.symbol === "ALSO"), false);
    assert.ok(picks.length <= 10);
    assert.equal(picks.every((pick) => pick.rsiStatus !== "Weak"), true);
    assert.equal(picks.some((pick) => pick.symbol === "FADE"), false);
  });

  it("ranks a held close ahead of a day that already spent the circuit", () => {
    const build = (lastClose: number, lastHigh: number, lastLow: number, lastVolume: number) => {
      const bars: Bar[] = [];
      let price = 40;
      for (let i = 0; i < 90; i += 1) {
        price *= 1.004;
        const close = i === 89 ? lastClose : price;
        const day = String((i % 27) + 1).padStart(2, "0");
        const month = i < 27 ? "01" : i < 54 ? "02" : "03";
        bars.push({
          time: `2026-${month}-${day}`,
          open: close * 0.995,
          high: i === 89 ? lastHigh : close * 1.01,
          low: i === 89 ? lastLow : close * 0.99,
          close,
          volume: i === 89 ? lastVolume : 100_000,
        });
      }
      return bars;
    };
    const held = build(57.2, 57.4, 56.2, 160_000);
    const spent = build(62.5, 62.8, 57.4, 160_000);
    const row = (symbol: string, close: number) => ({ symbol, name: symbol, sector: "Test", close, bias: "LONG", score: 80 });
    const picks = rankTopLong(
      [row("SPENT", spent[spent.length - 1]!.close), row("HELD", held[held.length - 1]!.close)],
      [
        { symbol: "HELD", bars: held },
        { symbol: "SPENT", bars: spent },
      ],
      [],
    );
    assert.equal(picks.some((pick) => pick.symbol === "SPENT"), false);
    assert.equal(picks[0]?.symbol, "HELD");
  });
});

function liquidBars(count: number, volumeAt: (index: number) => number, priceAt?: (index: number) => number): Bar[] {
  return weekdaysEnding("2026-10-21", count).map((time, i) => {
    const close = priceAt ? priceAt(i) : 80 + i * 0.05;
    return { time, open: close - 0.2, high: close + 0.1, low: close - 0.3, close, volume: volumeAt(i) };
  });
}

function stubRow(partial: Partial<ScanRow> & Pick<ScanRow, "symbol" | "sector" | "bias">): ScanRow {
  return {
    name: partial.symbol,
    close: 100,
    score: 50,
    grade: "C",
    impulse: "blue",
    weeklyTrend: "flat",
    entry: null,
    stop: null,
    tp1: null,
    tp2: null,
    tp3: null,
    risk: null,
    nextLevel: null,
    nextLevelLabel: null,
    rToLevel: null,
    shares: 0,
    positionValue: 0,
    nearDemand: false,
    nearSupply: false,
    baseBreakout: false,
    baseBreakdown: false,
    avgVolume20: 0,
    buySide: null,
    sellSide: null,
    liquiditySide: "none",
    liquidityDist: null,
    volMultiple: null,
    high52: null,
    low52: null,
    distHigh52: null,
    rsi: null,
    adx: null,
    pivot: null,
    r1: null,
    s1: null,
    bearPower: null,
    bullPower: null,
    bearScore: 0,
    bullScore: 0,
    rs20: null,
    kmi: false,
    setup: "watch",
    circuitRisk: false,
    parts: [],
    triggered: false,
    ...partial,
  };
}

describe("phase 1 fixes", () => {
  it("scores a 150-bar history instead of waiting for EMA 200", () => {
    // Was "Needs 200 daily bars". Classic V1 keeps only the 120-bar minimum, so this history is scored.
    const bars = liquidBars(150, () => 200_000);
    const result = evaluateSymbol({ symbol: "SHORT", name: "Short", sector: "Cement" }, bars, DEFAULT_SETTINGS, "2026-10-21");
    assert.equal(result.skip, null);
    assert.notEqual(result.row, null);
  });

  it("measures volume expansion with today inside the 20-session average", () => {
    // Phase 1 dropped today and expected 5. Classic V1 includes it: (500000 + 19*100000) / 20 = 120000, so 500000/120000 = 4.17.
    const bars = liquidBars(220, (i) => (i === 219 ? 500_000 : 100_000));
    const result = evaluateSymbol({ symbol: "VOL", name: "Vol", sector: "Cement" }, bars, DEFAULT_SETTINGS, "2026-10-21");
    assert.equal(result.row?.volMultiple, 4.17);
  });

  it("keeps adx() as the strength series and requires rising bars to print +DI above -DI", () => {
    const bars = weekdaysEnding("2026-10-21", 80).map((time, i) => ({
      time,
      open: 100 + i,
      high: 101 + i,
      low: 99.5 + i,
      close: 100.6 + i,
      volume: 10_000,
    }));
    const full = adxFull(bars);
    assert.deepEqual(adx(bars), full.adx);
    const last = bars.length - 1;
    assert.ok((full.plusDI[last] ?? 0) > (full.minusDI[last] ?? 0));
  });

  it("ignores a weekly histogram wiggle smaller than 0.02 of weekly ATR", () => {
    assert.equal(WEEKLY_SLOPE_ATR, 0.02);
    assert.deepEqual(weeklySlopeFlags(0.019, 1), { up: false, down: false });
    assert.deepEqual(weeklySlopeFlags(0.021, 1), { up: true, down: false });
    assert.deepEqual(weeklySlopeFlags(-0.021, 1), { up: false, down: true });
    assert.deepEqual(weeklySlopeFlags(0.01, null), { up: true, down: false });
  });
});

describe("phase 2 and 3 fields", () => {
  it("logs a gap wider than one circuit and does not rewrite the bar", () => {
    const bars: Bar[] = [
      { time: "2026-01-01", open: 100, high: 101, low: 99, close: 100, volume: 1 },
      { time: "2026-01-02", open: 120, high: 121, low: 119, close: 120, volume: 1 },
      { time: "2026-01-05", open: 121, high: 122, low: 120, close: 121, volume: 1 },
    ];
    const gaps = gapEvents(bars);
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0]?.time, "2026-01-02");
    assert.equal(gaps[0]?.gapPct, 20);
    assert.equal(bars[1]?.open, 120);
  });

  it("treats a short index history as a neutral regime", () => {
    assert.equal(marketRegimeOf([], "2026-10-21"), "neutral");
  });

  it("flags thin trading and keeps that reason on the blocker list without zeroing V1", () => {
    const bars = liquidBars(220, (i) => (i >= 214 ? 0 : 200_000), (i) => {
      if (i < 214) return 80 + i * 0.05;
      return 90;
    }).map((bar, i) => (i >= 214 ? { ...bar, open: 90, high: 90, low: 90, close: 90, volume: 0 } : bar));
    const result = evaluateSymbol({ symbol: "THIN2", name: "Thin", sector: "Cement" }, bars, DEFAULT_SETTINGS, "2026-10-21");
    assert.equal(result.row?.thinTrading, true);
    assert.ok(result.row?.blockers?.includes("Thin trading"));
    assert.equal(result.row?.grade, gradeOf(result.row?.score ?? 0));
    assert.equal(result.row?.scoreV2, result.row?.scoreV2Base);
    assert.ok((result.row?.score ?? 0) > 0 || result.row?.bias === "NONE");
  });

  it("adds RS points once, and inverts them for a short", () => {
    const rows = [
      stubRow({ symbol: "A", sector: "Banks", bias: "LONG", rs20: 10, scoreV2Base: 40 }),
      stubRow({ symbol: "B", sector: "Banks", bias: "LONG", rs20: 0, scoreV2Base: 40 }),
      stubRow({ symbol: "C", sector: "Banks", bias: "SHORT", rs20: 10, scoreV2Base: 40 }),
      stubRow({ symbol: "D", sector: "Banks", bias: "LONG", rs20: -5, scoreV2Base: 40 }),
      stubRow({ symbol: "E", sector: "Banks", bias: "LONG", rs20: 5, scoreV2Base: 40 }),
    ];
    annotateRanks(rows);
    const once = rows.map((row) => row.scoreV2);
    annotateRanks(rows);
    assert.deepEqual(rows.map((row) => row.scoreV2), once);
    const bySymbol = new Map(rows.map((row) => [row.symbol, row]));
    assert.equal(bySymbol.get("A")?.rs20Rank, 75);
    assert.equal(bySymbol.get("C")?.rs20Rank, 100);
    assert.ok((bySymbol.get("A")?.scoreV2 ?? 0) > (bySymbol.get("C")?.scoreV2 ?? 0));
    assert.equal(bySymbol.get("A")?.sectorRs20 != null, true);
    assert.equal(bySymbol.get("A")?.gradeV2, gradeOf(bySymbol.get("A")?.scoreV2 ?? 0));
  });

  it("keeps V2 relative strength on the hysteresis side when the classic bias is short", () => {
    // A flat V2 week is not a short. Inverting RS from the classic bias would change score V2.
    const flat = [stubRow({ symbol: "S", sector: "Banks", bias: "SHORT", biasV2: "NONE", rs20: 5, scoreV2Base: 40 })];
    annotateRanks(flat);
    assert.equal(flat[0]?.scoreV2, 48);
    const short = [stubRow({ symbol: "S", sector: "Banks", bias: "SHORT", biasV2: "SHORT", rs20: 5, scoreV2Base: 40 })];
    annotateRanks(short);
    assert.equal(short[0]?.scoreV2, 40);
  });
});

describe("adx regression", () => {
  /** Strength series from before adx() delegated to adxFull. Kept so a DI refactor cannot drift ADX. */
  function adxLegacy(bars: Bar[], period = 14): (number | null)[] {
    const out: (number | null)[] = Array(bars.length).fill(null);
    if (bars.length < period * 2 + 1) return out;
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
    const dx: number[] = [];
    const at: number[] = [];
    const push = (barIndex: number) => {
      const plus = trS === 0 ? 0 : (100 * plusS) / trS;
      const minus = trS === 0 ? 0 : (100 * minusS) / trS;
      const den = plus + minus;
      dx.push(den === 0 ? 0 : (100 * Math.abs(plus - minus)) / den);
      at.push(barIndex);
    };
    push(period);
    for (let i = period; i < tr.length; i += 1) {
      trS = trS - trS / period + tr[i];
      plusS = plusS - plusS / period + plusDM[i];
      minusS = minusS - minusS / period + minusDM[i];
      push(i + 1);
    }
    if (dx.length < period) return out;
    let value = 0;
    for (let i = 0; i < period; i += 1) value += dx[i];
    value /= period;
    out[at[period - 1]] = value;
    for (let i = period; i < dx.length; i += 1) {
      value = (value * (period - 1) + dx[i]) / period;
      out[at[i]] = value;
    }
    return out;
  }

  it("matches the pre-adxFull strength series and a frozen tail", () => {
    const bars = weekdaysEnding("2026-10-21", 80).map((time, i) => {
      const wave = Math.sin(i / 3) * 4;
      const drift = i * 0.15;
      const close = 100 + drift + wave;
      return {
        time,
        open: close - 0.4,
        high: close + 1.2 + (i % 4) * 0.2,
        low: close - 1.1 - (i % 3) * 0.15,
        close,
        volume: 10_000 + i * 25,
      };
    });
    const legacy = adxLegacy(bars);
    const next = adx(bars);
    assert.deepEqual(next, legacy);
    assert.deepEqual(next, adxFull(bars).adx);
    const tail = next.slice(-3).map((n) => (n == null ? null : Math.round(n * 1e6) / 1e6));
    assert.deepEqual(tail, [21.951384, 23.556347, 25.350312]);
  });
});

describe("split sessions and locks", () => {
  it("ignores the SYS ex-date and still flags an ordinary lower lock", () => {
    assert.equal(
      recentLowerLock("SYS", [
        { time: "2025-05-30", open: 544, high: 545, low: 540, close: 544.1, volume: 1 },
        { time: "2025-06-02", open: 108.82, high: 110, low: 100, close: 103.4, volume: 1 },
      ]),
      false,
    );
    assert.equal(
      recentLowerLock("OGDC", [
        { time: "2025-05-30", open: 100, high: 101, low: 99, close: 100, volume: 1 },
        { time: "2025-06-02", open: 90, high: 91, low: 88, close: 90, volume: 1 },
      ]),
      true,
    );
  });
});


