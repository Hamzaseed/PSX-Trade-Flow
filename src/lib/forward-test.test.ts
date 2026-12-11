import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Bar } from "./bars.ts";
import {
  appendSignals,
  cappedFromSignal,
  elderSignal,
  emptyForwardBook,
  forwardCsv,
  GATE_INDEPENDENT,
  isActionable,
  notActionableReasons,
  resolveOutcome,
  scaleAfter,
  signalFromRow,
  summarize,
  visitForwardBook,
  type ForwardRecord,
  type ForwardSignal,
} from "./forward-test.ts";

function bar(time: string, open: number, high: number, low: number, close: number): Bar {
  return { time, open, high, low, close, volume: 1_000 };
}

function signal(patch: Partial<ForwardSignal> = {}): ForwardSignal {
  return {
    symbol: "TEST",
    date: "2024-01-02",
    entry: 100,
    stop: 90,
    risk: 10,
    tp1: 110,
    tp2: 120,
    tp3: 130,
    score: 80,
    v1Model: "classic",
    scoreV2: 70,
    regime: "strong",
    blockers: [],
    actionable: true,
    riskPct: 0.1,
    knownScale: 1,
    ...patch,
  };
}

function pending(row: ForwardSignal): ForwardRecord {
  return {
    signal: row,
    outcome: { status: "pending", filled: false, fillTime: null, fillPx: null, exitTime: null, exitKind: null, rNet: null },
  };
}

describe("actionable checklist", () => {
  const clean = {
    blockers: [] as string[],
    circuitRisk: false,
    entry: 100,
    stop: 90,
    risk: 10,
    tp2: 120,
    entryStatus: "actionable" as const,
  };

  it("requires an empty blocker list, no circuit risk, TP2 at least 2R, and an actionable entry", () => {
    assert.equal(isActionable(clean), true);
    assert.equal(isActionable({ ...clean, tp2: 119.99 }), false);
    assert.equal(isActionable({ ...clean, blockers: ["Thin trading"] }), false);
    assert.equal(isActionable({ ...clean, circuitRisk: true }), false);
    assert.equal(isActionable({ ...clean, entryStatus: "far" }), false);
    assert.equal(isActionable({ ...clean, entryStatus: "late" }), false);
    assert.deepEqual(notActionableReasons({ ...clean, entryStatus: "far", blockers: [] }), ["Entry is far"]);
    assert.ok(notActionableReasons({ ...clean, blockers: ["Thin trading"] }).includes("Thin trading"));
  });
});

describe("append-only log", () => {
  it("keeps the first snapshot when the same symbol and date is logged again", () => {
    const first = signal({ score: 61, scoreV2: 40 });
    const log = appendSignals([], [first]);
    const again = appendSignals(log, [signal({ score: 90, scoreV2: 88, entry: 140, blockers: ["Thin trading"] })]);
    assert.equal(again, log);
    assert.equal(log[0].signal.score, 61);
    assert.equal(log[0].signal.entry, 100);
    assert.deepEqual(log[0].signal.blockers, []);
    const added = appendSignals(log, [signal({ symbol: "NEXT", date: "2024-01-03" })]);
    assert.equal(added.length, 2);
    assert.equal(log.length, 1);
    assert.equal(added[0].signal.score, 61);
  });

  it("logs a long with an entry and stop, and skips everything else", () => {
    const row = {
      symbol: "OGDC",
      bias: "LONG",
      entry: 100,
      stop: 90,
      risk: 10,
      tp1: 110,
      tp2: 120,
      tp3: 130,
      score: 77,
      scoreV2: 66,
      marketRegime: "neutral",
      blockers: [],
      circuitRisk: false,
      entryStatus: "actionable" as const,
    };
    const logged = signalFromRow(row, "2024-06-03");
    assert.ok(logged);
    assert.equal(logged.score, 77);
    assert.equal(logged.scoreV2, 66);
    assert.equal(logged.actionable, true);
    assert.equal(signalFromRow({ ...row, bias: "SHORT" }, "2024-06-03"), null);
    assert.equal(signalFromRow({ ...row, entry: null }, "2024-06-03"), null);
  });
});

describe("outcome resolution", () => {
  it("fills at the open when the open is already through the buy stop", () => {
    const bars = [
      bar("2024-01-02", 95, 99, 94, 98),
      bar("2024-01-03", 104, 108, 103, 106),
      bar("2024-01-04", 106, 107, 100, 101),
      bar("2024-01-05", 101, 102, 96, 97),
    ];
    const done = resolveOutcome(pending(signal()), bars);
    assert.equal(done.outcome.filled, true);
    assert.equal(done.outcome.fillPx, 104);
    assert.equal(done.outcome.status, "open");
    assert.equal(done.outcome.rNet, null);
  });

  it("lets the stop beat the target on the same bar", () => {
    const bars = [
      bar("2024-01-02", 95, 99, 94, 98),
      bar("2024-01-03", 101, 130, 80, 100),
    ];
    const done = resolveOutcome(pending(signal()), bars);
    assert.equal(done.outcome.status, "closed");
    assert.equal(done.outcome.exitKind, "stop");
    assert.ok(done.outcome.rNet != null && done.outcome.rNet < 0);
  });

  it("books 0R before cost when the fill is already through a target", () => {
    const bars = [
      bar("2024-01-02", 95, 99, 94, 98),
      bar("2024-01-03", 125, 128, 120, 126),
    ];
    const done = resolveOutcome(pending(signal()), bars);
    assert.equal(done.outcome.exitKind, "target");
    assert.ok(Math.abs((done.outcome.rNet ?? 0) - -0.0625) < 1e-9);
  });

  it("closes on the close 15 sessions after the fill when neither stop nor target hits", () => {
    const bars = [bar("2024-01-02", 95, 99, 94, 98)];
    for (let i = 0; i < 16; i += 1) {
      const day = String(3 + i).padStart(2, "0");
      bars.push(bar(`2024-01-${day}`, 101, 105, 100, 102));
    }
    const done = resolveOutcome(pending(signal({ tp1: null, tp2: null, tp3: null })), bars);
    assert.equal(done.outcome.status, "closed");
    assert.equal(done.outcome.exitKind, "time");
    assert.equal(done.outcome.exitTime, "2024-01-18");
    const r = (102 - 101) / 10 - (0.005 * 101) / 10;
    assert.ok(Math.abs((done.outcome.rNet ?? 0) - r) < 1e-9);
    assert.equal(resolveOutcome(done, bars.concat([bar("2024-01-19", 80, 80, 70, 70)])), done);
  });

  it("counts an unfinished fill window as still pending, and a finished miss as unfilled with no R", () => {
    const early = [bar("2024-01-02", 95, 99, 94, 98), bar("2024-01-03", 97, 99, 96, 98)];
    const pendingRow = resolveOutcome(pending(signal()), early);
    assert.equal(pendingRow.outcome.status, "pending");
    assert.equal(pendingRow.outcome.rNet, null);
    const missed = [
      ...early,
      bar("2024-01-04", 97, 98, 96, 97),
      bar("2024-01-05", 97, 99, 96, 98),
    ];
    const done = resolveOutcome(pending(signal()), missed);
    assert.equal(done.outcome.status, "unfilled");
    assert.equal(done.outcome.filled, false);
    assert.equal(done.outcome.rNet, null);
    const frozen = resolveOutcome(done, [bar("2024-01-06", 140, 150, 130, 145), ...missed]);
    assert.equal(frozen, done);
  });

  it("does not rewrite a closed outcome", () => {
    const bars = [
      bar("2024-01-02", 95, 99, 94, 98),
      bar("2024-01-03", 101, 102, 80, 90),
    ];
    const closed = resolveOutcome(pending(signal()), bars);
    assert.equal(closed.outcome.exitKind, "stop");
    const later = bars.concat([bar("2024-01-04", 200, 220, 190, 210)]);
    assert.equal(resolveOutcome(closed, later), closed);
  });

  it("scales frozen prices by splits whose ex-date is after the signal and were not known yet", () => {
    assert.equal(scaleAfter([{ exDate: "2024-02-01", ratio: 2 }, { exDate: "2023-01-01", ratio: 5 }], "2024-01-02"), 2);
    const bars = [
      bar("2024-01-02", 47, 49, 46, 48),
      bar("2024-01-03", 52, 54, 51, 53),
      bar("2024-01-04", 53, 54, 40, 42),
    ];
    const done = resolveOutcome(pending(signal({ knownScale: 1 })), bars, [{ exDate: "2024-02-01", ratio: 2 }]);
    assert.equal(done.outcome.filled, true);
    assert.equal(done.outcome.fillPx, 52);
    assert.equal(done.outcome.exitKind, "stop");
    const already = resolveOutcome(pending(signal({ knownScale: 2, entry: 100, stop: 90, risk: 10 })), [
      bar("2024-01-02", 95, 99, 94, 98),
      bar("2024-01-03", 101, 102, 100, 101),
    ], [{ exDate: "2024-02-01", ratio: 2 }]);
    assert.equal(already.outcome.fillPx, 101);
  });
});

describe("forward summary gate", () => {
  it("stays shut without 300 independent trades, even when every R is positive", () => {
    const records: ForwardRecord[] = [];
    for (let i = 0; i < 12; i += 1) {
      records.push({
        signal: signal({ symbol: `N${i}`, date: `2024-02-${String(i + 1).padStart(2, "0")}` }),
        outcome: { status: "closed", filled: true, fillTime: "2024-02-20", fillPx: 100, exitTime: "2024-03-01", exitKind: "target", rNet: 1 },
      });
    }
    const summary = summarize(records, 1);
    assert.equal(summary.independent < GATE_INDEPENDENT, true);
    assert.equal(summary.gateOpen, false);
    assert.equal(summary.meanR, 1);
    assert.equal(summary.fillRate, 1);
  });

  it("opens only when the independent week-cluster 98.3% interval is entirely above zero", () => {
    const records: ForwardRecord[] = [];
    for (let i = 0; i < GATE_INDEPENDENT; i += 1) {
      const month = String(1 + (i % 9)).padStart(2, "0");
      const day = String(1 + (i % 27)).padStart(2, "0");
      records.push({
        signal: signal({ symbol: `S${i}`, date: `2024-${month}-${day}` }),
        outcome: { status: "closed", filled: true, fillTime: `2024-${month}-${day}`, fillPx: 100, exitTime: `2024-${month}-${day}`, exitKind: "target", rNet: 0.4 },
      });
    }
    const summary = summarize(records, 2);
    assert.equal(summary.independent, GATE_INDEPENDENT);
    assert.equal(summary.gateOpen, true);
    assert.ok((summary.ci983[0] ?? 0) > 0);
    records[0] = {
      ...records[0],
      outcome: { ...records[0].outcome, rNet: -400 },
    };
    const broken = summarize(records, 3);
    assert.equal(broken.gateOpen, false);
  });

  it("does not count a second fill on the same name until the first has exited", () => {
    const records: ForwardRecord[] = [
      {
        signal: signal({ date: "2024-01-02" }),
        outcome: { status: "closed", filled: true, fillTime: "2024-01-03", fillPx: 100, exitTime: "2024-01-20", exitKind: "time", rNet: 0.2 },
      },
      {
        signal: signal({ date: "2024-01-10" }),
        outcome: { status: "closed", filled: true, fillTime: "2024-01-11", fillPx: 100, exitTime: "2024-01-12", exitKind: "stop", rNet: -1 },
      },
      {
        signal: signal({ date: "2024-01-21" }),
        outcome: { status: "closed", filled: true, fillTime: "2024-01-22", fillPx: 100, exitTime: "2024-01-25", exitKind: "target", rNet: 1 },
      },
    ];
    assert.equal(summarize(records, 4).independent, 2);
    assert.equal(summarize(records, 4).closed, 3);
  });
});

describe("capped-stop plan", () => {
  it("uses the nearer of the structure stop and 3 ATR, and skips a risk wider than 7.5%", () => {
    const published = signal({ entry: 100, stop: 90, risk: 10, riskPct: 0.1 });
    const tight = cappedFromSignal(published, 2);
    assert.ok(tight);
    assert.equal(tight.plan, "capped");
    assert.equal(tight.stop, 94);
    assert.equal(tight.risk, 6);
    assert.equal(published.stop, 90);
    assert.equal(cappedFromSignal(published, 4), null);
    assert.equal(cappedFromSignal(published, null), null);
  });

  it("keeps both plans for the same name and date, and does not rewrite either", () => {
    const published = signal();
    const capped = cappedFromSignal(signal({ entry: 100, stop: 90, risk: 10, riskPct: 0.1 }), 2);
    assert.ok(capped);
    const log = appendSignals([], [published, capped]);
    assert.equal(log.length, 2);
    const again = appendSignals(log, [signal({ score: 99 }), { ...capped, stop: 80 }]);
    assert.equal(again, log);
    assert.equal(log[0].signal.plan, "published");
    assert.equal(log[1].signal.stop, 94);
  });

  it("does not log a signal on a date already marked missed", () => {
    const log = appendSignals([], [signal({ date: "2026-11-20" })], ["2026-11-20"]);
    assert.equal(log.length, 0);
  });
});

describe("missed session window", () => {
  it("does not backfill a session whose 17:00 window already closed", () => {
    const book = { ...emptyForwardBook(), seenWindow: "2026-11-19" };
    const mondayEvening = visitForwardBook(book, new Date("2026-11-23T13:00:00Z"));
    assert.equal(mondayEvening.allowSession, "2026-11-23");
    assert.deepEqual(mondayEvening.book.missed, ["2026-11-20"]);
    const logged = appendSignals(mondayEvening.book.records, [signal({ date: "2026-11-20" })], mondayEvening.book.missed);
    assert.equal(logged.length, 0);
    const mondayMorning = visitForwardBook(
      { ...emptyForwardBook(), seenWindow: "2026-11-20" },
      new Date("2026-11-23T06:00:00Z"),
    );
    assert.equal(mondayMorning.allowSession, null);
    assert.deepEqual(mondayMorning.book.missed, []);
  });

  it("still allows the session while its window is open, including the next morning", () => {
    const fridayEvening = visitForwardBook(emptyForwardBook(), new Date("2026-11-20T13:00:00Z"));
    assert.equal(fridayEvening.allowSession, "2026-11-20");
    const saturdayMorning = visitForwardBook(fridayEvening.book, new Date("2026-11-21T06:00:00Z"));
    assert.equal(saturdayMorning.allowSession, "2026-11-20");
    assert.deepEqual(saturdayMorning.book.missed, []);
  });
});

describe("forward csv", () => {
  it("writes both plans and a missed date", () => {
    const published = signal({ symbol: "OGDC" });
    const capped = cappedFromSignal(published, 2);
    assert.ok(capped);
    const log = appendSignals([], [published, capped]);
    const csv = forwardCsv(log, ["2026-11-20"]);
    assert.match(csv, /^plan,symbol,date,/);
    assert.match(csv, /published,OGDC,2024-01-02,/);
    assert.match(csv, /,80,classic,70,/);
    assert.match(csv, /capped,OGDC,2024-01-02,100,94,/);
    assert.match(csv, /missed,,2026-11-20,/);
  });

  it("logs an Elder long as a third plan and leaves the other two plans alone", () => {
    const published = signal({ symbol: "OGDC" });
    const capped = cappedFromSignal(published, 2);
    assert.ok(capped);
    const bars = [
      bar("2024-01-02", 10, 11, 9, 10.5),
      bar("2024-01-03", 10.5, 12, 10, 11),
      bar("2024-01-04", 11, 11.5, 10.2, 11),
      bar("2024-01-05", 11, 13, 10.4, 12),
      bar("2024-01-06", 12, 14, 11.5, 13),
    ];
    const elder = elderSignal("OGDC", "2024-01-06", bars);
    assert.ok(elder);
    assert.equal(elder.plan, "elder");
    assert.equal(elder.entry, 14.01);
    assert.equal(elder.stop, 8.99);
    const log = appendSignals([], [published, capped, elder]);
    assert.deepEqual(
      log.map((row) => row.signal.plan),
      ["published", "capped", "elder"],
    );
    assert.equal(log[0].signal.entry, 100);
    assert.equal(log[0].signal.stop, 90);
    assert.equal(log[1].signal.stop, capped.stop);
    const again = appendSignals(log, [elder]);
    assert.equal(again.length, 3);
  });
});
