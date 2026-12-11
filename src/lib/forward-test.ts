import type { Bar } from "./bars.ts";
import { actionsFor, exDatesFor } from "./adjust.ts";
import { tick } from "./circuit.ts";
import { addDays, confirmedSessionDate, scanWindowDate, weekdayIndex } from "./time.ts";

/** Research cost, not a Settings field. The panel names this 0.5%. */
export const FORWARD_COST = 0.005;
export const FORWARD_FILL_WINDOW = 3;
export const FORWARD_HOLD = 15;
export const GATE_INDEPENDENT = 300;
/** Bonferroni 98.3% tails for three tests: (0.05 / 3) / 2. */
export const GATE_TAIL = 0.05 / 3 / 2;
/** Capped plan: stop distance is the nearer of the structure stop and this many ATRs. */
export const CAPPED_ATR = 3;
/** A capped plan wider than one ordinary circuit is not logged. */
export const CAPPED_RISK = 0.075;

export type ActionableInput = {
  blockers?: readonly string[] | null;
  circuitRisk?: boolean | null;
  entry?: number | null;
  stop?: number | null;
  risk?: number | null;
  tp2?: number | null;
  entryStatus?: string | null;
};

export function tp2Multiple(row: ActionableInput): number | null {
  if (row.entry == null || row.tp2 == null || row.risk == null || !(row.risk > 0)) return null;
  return Math.abs(row.tp2 - row.entry) / row.risk;
}

/** No blockers, stop inside one circuit, TP2 at least 2R, entry not far or late. */
export function isActionable(row: ActionableInput): boolean {
  if ((row.blockers?.length ?? 0) > 0) return false;
  if (row.circuitRisk === true) return false;
  const multiple = tp2Multiple(row);
  if (multiple == null || multiple < 2) return false;
  return row.entryStatus === "actionable";
}

export function notActionableReasons(row: ActionableInput): string[] {
  if (isActionable(row)) return [];
  const reasons: string[] = [];
  for (const item of row.blockers ?? []) reasons.push(item);
  if (row.circuitRisk === true && !reasons.some((item) => item.toLowerCase().includes("circuit"))) {
    reasons.push("Stop wider than one circuit");
  }
  const multiple = tp2Multiple(row);
  if (row.entry != null && (multiple == null || multiple < 2) && !reasons.some((item) => item.includes("TP2"))) {
    reasons.push("TP2 under 2R");
  }
  if (row.entryStatus === "far") reasons.push("Entry is far");
  if (row.entryStatus === "late" && !reasons.some((item) => item.toLowerCase().includes("late"))) reasons.push("Entry is late");
  if (row.entry == null || row.stop == null || row.risk == null || !(row.risk > 0)) {
    if (!reasons.some((item) => item.toLowerCase().includes("entry"))) reasons.push("No entry and stop");
  }
  if (reasons.length === 0) reasons.push("Not actionable");
  return reasons;
}

export type ForwardSignal = {
  symbol: string;
  date: string;
  entry: number;
  stop: number;
  risk: number;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  /** V1. Never the model currently shown in the table. */
  score: number;
  /** Which V1 rule set produced `score`. Classic is the pre-Phase-1 path. */
  v1Model: "classic";
  scoreV2: number | null;
  regime: string;
  blockers: string[];
  actionable: boolean;
  /** risk / entry, as a fraction. */
  riskPct: number;
  /** published keeps the scanner stop. capped tightens it. elder is the Elder long. Missing means published. */
  plan?: "published" | "capped" | "elder";
  /**
   * Product of split ratios whose ex-date is after `date`, at the moment this
   * snapshot was written. Later ratios scale the frozen prices. This field is
   * part of the snapshot and is never rewritten.
   */
  knownScale: number;
};

export type ForwardOutcome = {
  status: "pending" | "unfilled" | "open" | "closed";
  filled: boolean;
  fillTime: string | null;
  fillPx: number | null;
  exitTime: string | null;
  exitKind: "stop" | "target" | "time" | null;
  rNet: number | null;
};

export type ForwardRecord = {
  signal: ForwardSignal;
  outcome: ForwardOutcome;
};

export type ForwardBook = {
  records: ForwardRecord[];
  /** Session dates the app did not see inside that day's 17:00 window. Never backfilled. */
  missed: string[];
  /** Last scan-window id the app was open in. Empty until the first visit. */
  seenWindow: string;
};

export function emptyForwardBook(): ForwardBook {
  return { records: [], missed: [], seenWindow: "" };
}

export type SignalSource = ActionableInput & {
  symbol: string;
  bias?: string | null;
  entry?: number | null;
  stop?: number | null;
  risk?: number | null;
  tp1?: number | null;
  tp2?: number | null;
  tp3?: number | null;
  score: number;
  scoreV2?: number | null;
  marketRegime?: string | null;
};

const EMPTY_OUTCOME: ForwardOutcome = {
  status: "pending",
  filled: false,
  fillTime: null,
  fillPx: null,
  exitTime: null,
  exitKind: null,
  rNet: null,
};

export function scaleAfter(actions: readonly { exDate: string; ratio: number }[], signalDate: string): number {
  let scale = 1;
  for (const action of actions) {
    if (action.exDate > signalDate && action.ratio > 0) scale *= action.ratio;
  }
  return scale;
}

export function signalFromRow(row: SignalSource, date: string): ForwardSignal | null {
  if (row.bias !== "LONG") return null;
  if (row.entry == null || row.stop == null || row.risk == null || !(row.entry > 0) || !(row.risk > 0)) return null;
  return {
    symbol: row.symbol,
    date,
    entry: row.entry,
    stop: row.stop,
    risk: row.risk,
    tp1: row.tp1 ?? null,
    tp2: row.tp2 ?? null,
    tp3: row.tp3 ?? null,
    score: row.score,
    v1Model: "classic",
    scoreV2: row.scoreV2 ?? null,
    regime: row.marketRegime ?? "",
    blockers: [...(row.blockers ?? [])],
    actionable: isActionable(row),
    riskPct: row.risk / row.entry,
    knownScale: scaleAfter(actionsFor(row.symbol), date),
    plan: "published",
  };
}

/**
 * Second plan. Stop distance is min(structure, 3 ATR). Wider than 7.5% of
 * entry is skipped, not logged. The published snapshot is not modified.
 */
export function cappedFromSignal(published: ForwardSignal, atrNow: number | null): ForwardSignal | null {
  if (!(published.entry > 0) || !(published.stop < published.entry)) return null;
  if (atrNow == null || !(atrNow > 0)) return null;
  const structure = published.entry - published.stop;
  const dist = Math.min(structure, CAPPED_ATR * atrNow);
  if (!(dist > 0) || dist / published.entry > CAPPED_RISK) return null;
  const stop = Math.round((published.entry - dist) * 100) / 100;
  const risk = published.entry - stop;
  if (!(risk > 0) || risk / published.entry > CAPPED_RISK) return null;
  return {
    ...published,
    plan: "capped",
    stop,
    risk,
    riskPct: risk / published.entry,
    blockers: published.blockers.slice(),
  };
}

/**
 * Third plan. Logged only for an Elder long. Entry is the high plus one tick.
 * Stop is the five-bar low minus one tick, the same price the Elder screen shows.
 * Published and capped snapshots are not touched.
 */
export function elderSignal(symbol: string, date: string, bars: readonly Bar[]): ForwardSignal | null {
  if (bars.length < 5) return null;
  const last = bars.length - 1;
  const bar = bars[last];
  if (!bar || !(bar.high > 0)) return null;
  const step = tick(bar.close);
  const entry = Math.round((bar.high + step) * 100) / 100;
  let swing = bar.low;
  for (let i = last - 4; i <= last; i += 1) swing = Math.min(swing, bars[i]?.low ?? swing);
  const stop = Math.round((swing - step) * 100) / 100;
  const risk = entry - stop;
  if (!(entry > 0) || !(risk > 0)) return null;
  return {
    symbol,
    date,
    entry,
    stop,
    risk,
    tp1: null,
    tp2: null,
    tp3: null,
    score: 0,
    v1Model: "classic",
    scoreV2: null,
    regime: "",
    blockers: [],
    actionable: false,
    riskPct: risk / entry,
    knownScale: scaleAfter(actionsFor(symbol), date),
    plan: "elder",
  };
}

function planName(plan: ForwardSignal["plan"]): "published" | "capped" | "elder" {
  if (plan === "capped" || plan === "elder") return plan;
  return "published";
}

/** First symbol+date+plan wins. An existing snapshot is returned unchanged. */
export function appendSignals(log: readonly ForwardRecord[], incoming: readonly ForwardSignal[], missed: readonly string[] = []): ForwardRecord[] {
  const seen = new Set(log.map((row) => signalKey(row.signal)));
  const blocked = new Set(missed);
  let next: ForwardRecord[] | null = null;
  for (const signal of incoming) {
    if (blocked.has(signal.date)) continue;
    const key = signalKey(signal);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!next) next = log.slice();
    next.push({
      signal: { ...signal, blockers: signal.blockers.slice(), plan: planName(signal.plan) },
      outcome: { ...EMPTY_OUTCOME },
    });
  }
  return next ?? (log as ForwardRecord[]);
}

function signalKey(signal: { symbol: string; date: string; plan?: ForwardSignal["plan"] }): string {
  return `${signal.symbol}|${signal.date}|${planName(signal.plan)}`;
}

function locked(symbol: string, bars: Bar[], index: number): boolean {
  if (index <= 0) return false;
  if (exDatesFor(symbol).has(bars[index].time)) return false;
  const bar = bars[index];
  const prev = bars[index - 1].close;
  if (!(prev > 0) || !(bar.close > 0)) return false;
  const move = Math.abs(bar.close - prev) / prev;
  const range = (bar.high - bar.low) / bar.close;
  return move >= 0.074 && range < 0.012;
}

function sameOutcome(a: ForwardOutcome, b: ForwardOutcome): boolean {
  return a.status === b.status && a.filled === b.filled && a.fillTime === b.fillTime && a.fillPx === b.fillPx && a.exitTime === b.exitTime && a.exitKind === b.exitKind && a.rNet === b.rNet;
}

/**
 * Buy-stop, next 3 sessions, fill at max(entry, open). Same-bar stop beats the
 * target. A fill already through a target is 0R before the 0.5% cost.
 * Time stop is the close 15 sessions after the fill. Unfilled has no R.
 * Closed and unfilled outcomes are frozen.
 */
export function resolveOutcome(
  record: ForwardRecord,
  bars: Bar[] | undefined,
  actions?: readonly { exDate: string; ratio: number }[],
): ForwardRecord {
  if (record.outcome.status === "closed" || record.outcome.status === "unfilled") return record;
  if (!bars || bars.length === 0) return record;
  const list = actions ?? actionsFor(record.signal.symbol);
  const known = record.signal.knownScale > 0 ? record.signal.knownScale : scaleAfter(list, record.signal.date);
  const extra = scaleAfter(list, record.signal.date) / known;
  const entry = record.signal.entry / extra;
  const stop = record.signal.stop / extra;
  const risk = record.signal.risk / extra;
  const scaleLevel = (level: number | null) => (level == null ? null : level / extra);
  const tp1 = scaleLevel(record.signal.tp1);
  const tp2 = scaleLevel(record.signal.tp2);
  const tp3 = scaleLevel(record.signal.tp3);
  if (!(risk > 0) || !(entry > 0)) return record;
  let signal = -1;
  for (let i = 0; i < bars.length; i += 1) {
    if (bars[i].time === record.signal.date) {
      signal = i;
      break;
    }
    if (bars[i].time > record.signal.date) break;
  }
  if (signal < 0) return record;
  const windowComplete = bars.length - 1 >= signal + FORWARD_FILL_WINDOW;
  let fill = -1;
  let fillPx = entry;
  for (let k = 1; k <= FORWARD_FILL_WINDOW && signal + k < bars.length; k += 1) {
    const index = signal + k;
    if (locked(record.signal.symbol, bars, index)) continue;
    if (bars[index].high >= entry) {
      fill = index;
      fillPx = Math.max(entry, bars[index].open);
      break;
    }
  }
  if (fill < 0) {
    if (!windowComplete) return record;
    const outcome: ForwardOutcome = { ...EMPTY_OUTCOME, status: "unfilled" };
    return sameOutcome(record.outcome, outcome) ? record : { signal: record.signal, outcome };
  }
  const planned = [tp1, tp2, tp3].filter((level): level is number => level != null && level > entry);
  if (planned.some((level) => fillPx >= level)) {
    const outcome: ForwardOutcome = {
      status: "closed",
      filled: true,
      fillTime: bars[fill].time,
      fillPx,
      exitTime: bars[fill].time,
      exitKind: "target",
      rNet: 0 - (FORWARD_COST * fillPx) / risk,
    };
    return { signal: record.signal, outcome };
  }
  const targets = planned.filter((level) => level > fillPx);
  const last = Math.min(bars.length - 1, fill + FORWARD_HOLD);
  const timeComplete = bars.length - 1 >= fill + FORWARD_HOLD;
  let exitPx = fillPx;
  let exitKind: ForwardOutcome["exitKind"] = null;
  let exitIndex = fill;
  for (let i = fill; i <= last; i += 1) {
    const bar = bars[i];
    const gapStop = bar.open <= stop;
    if (gapStop || bar.low <= stop) {
      exitPx = gapStop ? Math.min(stop, bar.open) : stop;
      exitKind = "stop";
      exitIndex = i;
      break;
    }
    if (targets.some((level) => bar.high >= level)) {
      exitPx = targets.find((level) => bar.high >= level) ?? targets[0];
      exitKind = "target";
      exitIndex = i;
      break;
    }
    if (i === last && timeComplete) {
      exitPx = bar.close;
      exitKind = "time";
      exitIndex = i;
    }
  }
  if (!exitKind) {
    const outcome: ForwardOutcome = {
      status: "open",
      filled: true,
      fillTime: bars[fill].time,
      fillPx,
      exitTime: null,
      exitKind: null,
      rNet: null,
    };
    return sameOutcome(record.outcome, outcome) ? record : { signal: record.signal, outcome };
  }
  const outcome: ForwardOutcome = {
    status: "closed",
    filled: true,
    fillTime: bars[fill].time,
    fillPx,
    exitTime: bars[exitIndex].time,
    exitKind,
    rNet: (exitPx - fillPx) / risk - (FORWARD_COST * fillPx) / risk,
  };
  return { signal: record.signal, outcome };
}

export function resolveLog(log: readonly ForwardRecord[], barsBySymbol: ReadonlyMap<string, Bar[]>): ForwardRecord[] {
  let changed = false;
  const next = log.map((record) => {
    const resolved = resolveOutcome(record, barsBySymbol.get(record.signal.symbol));
    if (resolved !== record) changed = true;
    return resolved;
  });
  return changed ? next : (log as ForwardRecord[]);
}

export type ForwardSummary = {
  signals: number;
  dates: number;
  firstDate: string | null;
  lastDate: string | null;
  decided: number;
  fills: number;
  fillRate: number | null;
  closed: number;
  wins: number;
  winRate: number | null;
  meanR: number | null;
  ci95: [number | null, number | null];
  independent: number;
  ci983: [number | null, number | null];
  gateOpen: boolean;
};

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const x = Math.min(sorted.length - 1, Math.max(0, p * (sorted.length - 1)));
  const lo = Math.floor(x);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (x - lo);
}

function weekKey(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const utc = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(utc.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((+utc - yearStart) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-${String(week).padStart(2, "0")}`;
}

function clusterCI(values: { key: string; r: number }[], rng: () => number, draws: number, tails: [number, number]): [number | null, number | null] {
  const by = new Map<string, number[]>();
  for (const row of values) {
    const list = by.get(row.key) ?? [];
    list.push(row.r);
    by.set(row.key, list);
  }
  const keys = [...by.keys()];
  if (keys.length === 0) return [null, null];
  const means: number[] = [];
  for (let i = 0; i < draws; i += 1) {
    let sum = 0;
    let n = 0;
    for (let k = 0; k < keys.length; k += 1) {
      const pick = by.get(keys[Math.floor(rng() * keys.length)]) ?? [];
      for (const r of pick) {
        sum += r;
        n += 1;
      }
    }
    if (n) means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  return [quantile(means, tails[0]), quantile(means, tails[1])];
}

/**
 * Descriptive summary only. `gateOpen` is a display flag. Nothing in this
 * module reads it to change a weight, a grade cutoff, or the V1 default.
 */
export function summarize(records: readonly ForwardRecord[], seed = 20261125): ForwardSummary {
  const dates = new Set<string>();
  let firstDate: string | null = null;
  let lastDate: string | null = null;
  let fills = 0;
  let unfilled = 0;
  const closedRows: { key: string; r: number }[] = [];
  let wins = 0;
  for (const record of records) {
    dates.add(record.signal.date);
    if (firstDate == null || record.signal.date < firstDate) firstDate = record.signal.date;
    if (lastDate == null || record.signal.date > lastDate) lastDate = record.signal.date;
    if (record.outcome.filled) fills += 1;
    else if (record.outcome.status === "unfilled") unfilled += 1;
    if (record.outcome.status === "closed" && record.outcome.rNet != null && Number.isFinite(record.outcome.rNet)) {
      closedRows.push({ key: record.signal.date, r: record.outcome.rNet });
      if (record.outcome.rNet > 0) wins += 1;
    }
  }
  const decided = fills + unfilled;
  const meanR = closedRows.length ? closedRows.reduce((sum, row) => sum + row.r, 0) / closedRows.length : null;
  const rng = mulberry32(seed);
  const ci95 = clusterCI(closedRows, rng, 800, [0.025, 0.975]);
  const sorted = records.filter((record) => record.outcome.filled).slice().sort((a, b) => (a.signal.date < b.signal.date ? -1 : a.signal.date > b.signal.date ? 1 : a.signal.symbol < b.signal.symbol ? -1 : 1));
  const until = new Map<string, string>();
  const independent: { key: string; r: number }[] = [];
  for (const record of sorted) {
    const busy = until.get(record.signal.symbol);
    if (busy && record.signal.date <= busy) continue;
    until.set(record.signal.symbol, record.outcome.exitTime ?? "9999-99-99");
    if (record.outcome.status === "closed" && record.outcome.rNet != null && Number.isFinite(record.outcome.rNet)) {
      independent.push({ key: weekKey(record.signal.date), r: record.outcome.rNet });
    }
  }
  const ci983 = clusterCI(independent, rng, 800, [GATE_TAIL, 1 - GATE_TAIL]);
  const gateOpen = independent.length >= GATE_INDEPENDENT && ci983[0] != null && ci983[0] > 0;
  return {
    signals: records.length,
    dates: dates.size,
    firstDate,
    lastDate,
    decided,
    fills,
    fillRate: decided > 0 ? fills / decided : null,
    closed: closedRows.length,
    wins,
    winRate: closedRows.length ? wins / closedRows.length : null,
    meanR,
    ci95,
    independent: independent.length,
    ci983,
    gateOpen,
  };
}

function latestSignalDate(records: readonly ForwardRecord[]): string {
  let latest = "";
  for (const row of records) if (row.signal.date > latest) latest = row.signal.date;
  return latest;
}

/** Weekday sessions strictly after `after` and strictly before `before`. */
export function sessionsBetween(after: string, before: string): string[] {
  const out: string[] = [];
  if (!after || !before || after >= before) return out;
  let day = addDays(after, 1);
  while (day < before) {
    const dow = weekdayIndex(day);
    if (dow !== 0 && dow !== 6) out.push(day);
    day = addDays(day, 1);
  }
  return out;
}

/**
 * Marks a session missed when its 17:00 window closed before the app was opened.
 * Signals may be appended only for `allowSession`. A missed date is never filled later.
 * The first visit does not invent a missed history; after that, gaps are recorded.
 */
export function visitForwardBook(book: ForwardBook, now = new Date()): { book: ForwardBook; allowSession: string | null } {
  const windowId = scanWindowDate(now);
  const confirmed = confirmedSessionDate(now);
  const allowSession = windowId === confirmed ? confirmed : null;
  const anchor = book.seenWindow || latestSignalDate(book.records);
  let missed = book.missed;
  if (anchor && windowId !== anchor) {
    const logged = new Set(missed);
    for (const row of book.records) logged.add(row.signal.date);
    const extra = sessionsBetween(anchor, windowId).filter((day) => !logged.has(day));
    if (extra.length) missed = [...missed, ...extra].sort();
  }
  if (missed === book.missed && book.seenWindow === windowId) return { book, allowSession };
  return { book: { records: book.records, missed, seenWindow: windowId }, allowSession };
}

function csvCell(value: string | number | boolean | null | undefined): string {
  const text = value == null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Published rows, capped rows, and missed dates. Suitable for the Export CSV button. */
export function forwardCsv(records: readonly ForwardRecord[], missed: readonly string[] = []): string {
  const headers = ["plan", "symbol", "date", "entry", "stop", "risk", "riskPct", "tp1", "tp2", "tp3", "score", "v1Model", "scoreV2", "regime", "actionable", "blockers", "status", "filled", "fillTime", "fillPx", "exitTime", "exitKind", "rNet"];
  const lines = [headers.join(",")];
  for (const row of records) {
    const signal = row.signal;
    const outcome = row.outcome;
    lines.push(
      [
        planName(signal.plan),
        signal.symbol,
        signal.date,
        signal.entry,
        signal.stop,
        signal.risk,
        signal.riskPct,
        signal.tp1,
        signal.tp2,
        signal.tp3,
        signal.score,
        signal.v1Model === "classic" ? "classic" : "",
        signal.scoreV2,
        signal.regime,
        signal.actionable ? "yes" : "no",
        signal.blockers.join("|"),
        outcome.status,
        outcome.filled ? "yes" : "no",
        outcome.fillTime,
        outcome.fillPx,
        outcome.exitTime,
        outcome.exitKind,
        outcome.rNet,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  for (const date of missed) {
    lines.push(["missed", "", date, "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", ""].join(","));
  }
  return lines.join("\n");
}
