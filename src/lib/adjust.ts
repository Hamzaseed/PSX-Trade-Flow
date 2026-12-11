import type { Bar } from "./bars.ts";
import actionsJson from "./corporate-actions.json" with { type: "json" };

/**
 * Verified share-count changes. `ratio` is new shares per old share.
 * Prices before `exDate` are divided by it. Volume is multiplied by it.
 * Cash dividends are not in this file: they move real value out of the price.
 * The feed's /historical route has no adjusted switch (start and end only).
 *
 * How to add a split or bonus:
 * 1. Read the PSX notice: book closure, entitlement, and the first ex session.
 * 2. On the raw feed, compare that session's open and low with prior close / ratio.
 *    A 1% open match is sufficient. A larger open residual can still be accepted
 *    when the notice is explicit and another print (often the low) lands on the
 *    theoretical price. Record the residual; do not force it to zero.
 * 3. Append one object to corporate-actions.json: symbol, exDate, ratio, type
 *    ("split" or "bonus"), and a source sentence that names the notice.
 * 4. Do not put cash dividends in that file.
 * 5. Re-run the adjust tests. The raw cache is never rewritten. Live scans and
 *    the backtest both call adjustBars, so they pick up the row together.
 * A clean ratio guess with no notice stays unverified. Those gaps are quarantined.
 */
export type CorporateAction = {
  symbol: string;
  exDate: string;
  ratio: number;
  type: "split" | "bonus";
  source: string;
};

function readAction(raw: (typeof actionsJson)[number]): CorporateAction {
  if (raw.type !== "split" && raw.type !== "bonus") throw new Error(`Bad corporate action type for ${raw.symbol}`);
  if (!(raw.ratio > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(raw.exDate)) throw new Error(`Bad corporate action for ${raw.symbol}`);
  return { symbol: raw.symbol, exDate: raw.exDate, ratio: raw.ratio, type: raw.type, source: raw.source };
}

export const CORPORATE_ACTIONS: readonly CorporateAction[] = actionsJson.map(readAction);

const bySymbol = new Map<string, CorporateAction[]>();
for (const action of CORPORATE_ACTIONS) {
  const list = bySymbol.get(action.symbol) ?? [];
  list.push(action);
  bySymbol.set(action.symbol, list);
}
for (const list of bySymbol.values()) list.sort((a, b) => (a.exDate < b.exDate ? 1 : -1));

export function actionsFor(symbol: string): readonly CorporateAction[] {
  return bySymbol.get(symbol) ?? [];
}

/** Sessions whose raw print is a verified split or bonus. Lock checks must skip these. */
export function exDatesFor(symbol: string): ReadonlySet<string> {
  const dates = new Set<string>();
  for (const action of actionsFor(symbol)) dates.add(action.exDate);
  return dates;
}

/**
 * Adjustment layer. Does not write into `bars`.
 * No verified action: the same array is returned, still unadjusted.
 */
export function adjustBars(bars: Bar[], symbol: string): Bar[] {
  const actions = actionsFor(symbol);
  if (actions.length === 0) return bars;
  const next = bars.map((bar) => ({ ...bar }));
  for (const action of actions) {
    if (!(action.ratio > 0)) continue;
    for (const bar of next) {
      if (bar.time >= action.exDate) continue;
      bar.open /= action.ratio;
      bar.high /= action.ratio;
      bar.low /= action.ratio;
      bar.close /= action.ratio;
      bar.volume *= action.ratio;
    }
  }
  return next;
}

/** Clean share factors: 2-for-1 and 5-for-1, plus ordinary bonus percentages. */
export const CLEAN_RATIOS: readonly number[] = [
  1.1, 1.15, 1.2, 1.25, 1.3, 1.4, 1.5, 1.6, 1.75, 2, 2.5, 3, 4, 5, 6, 9, 10,
];

const MATCH_TOLERANCE = 0.01;
/** One PSX circuit in the rulebook: 7.5% or Re 1, whichever is higher. Suspect-gap triage uses 7.5%. */
export const CIRCUIT_GAP = 0.075;
/**
 * Live quarantine uses the circuit the tape actually clears.
 * The rulebook floor is Re 1, and liquid names print a 10% band
 * (blue chips opened 7.6–10% together on 2026-04-08; a posted PTC band is ±10%).
 * An open inside that band is a limit print, not a corporate-action hole.
 * Half a percent of slack keeps a rounded 10.00% print out of quarantine.
 */
export function actionGapLimit(prevClose: number): number {
  if (!(prevClose > 0)) return 0.1;
  return Math.max(0.1, 1 / prevClose) + 0.005;
}
/** Sessions after an unverified gap during which EMA200, the 52-week window, and weekly MACD are still distorted. */
export const QUARANTINE_SESSIONS = 250;

export type GapKind = "split" | "bonus" | "cash-or-right" | "halt" | "news-or-data" | "unmatched-large";

export type SuspectGap = {
  symbol: string;
  time: string;
  index: number;
  gapPct: number;
  prevClose: number;
  open: number;
  volume: number;
  priorAvgVolume: number;
  factor: number | null;
  matchedRatio: number | null;
  matchError: number | null;
  kind: GapKind;
  verified: boolean;
};

function nearestClean(factor: number): number | null {
  let best: number | null = null;
  let bestErr = MATCH_TOLERANCE;
  for (const ratio of CLEAN_RATIOS) {
    const err = Math.abs(factor / ratio - 1);
    if (err <= bestErr) {
      best = ratio;
      bestErr = err;
    }
  }
  return best;
}

function nearestCleanLoose(factor: number, tolerance: number): { ratio: number; error: number } | null {
  let best: { ratio: number; error: number } | null = null;
  for (const ratio of CLEAN_RATIOS) {
    const error = Math.abs(factor / ratio - 1);
    if (error <= tolerance && (best == null || error < best.error)) best = { ratio, error };
  }
  return best;
}

/**
 * Every one-day open gap wider than one circuit, with a guess of the cause.
 * The guess is not a verification. Only corporate-actions.json verifies a share change.
 */
export function suspectGaps(symbol: string, bars: Bar[], threshold = CIRCUIT_GAP): SuspectGap[] {
  const verified = exDatesFor(symbol);
  const out: SuspectGap[] = [];
  for (let i = 1; i < bars.length; i += 1) {
    const prev = bars[i - 1].close;
    if (!(prev > 0) || !(bars[i].open > 0)) continue;
    const gap = (bars[i].open - prev) / prev;
    if (Math.abs(gap) <= threshold) continue;
    let priorVol = 0;
    let priorN = 0;
    for (let j = i - 1; j >= 1 && priorN < 20; j -= 1) {
      priorVol += bars[j].volume;
      priorN += 1;
    }
    const priorAvg = priorN > 0 ? priorVol / priorN : 0;
    const bar = bars[i];
    const locked = bar.high === bar.low && bar.low === bar.open && bar.open === bar.close;
    const thin = bar.volume === 0 || (priorAvg > 0 && bar.volume < priorAvg * 0.02);
    const factor = gap < 0 ? prev / bar.open : null;
    const loose = factor != null ? nearestCleanLoose(factor, 0.06) : null;
    let kind: GapKind;
    if (gap < 0 && loose && loose.error <= MATCH_TOLERANCE && loose.ratio >= 2) kind = "split";
    else if (gap < 0 && loose && loose.error <= MATCH_TOLERANCE) kind = "bonus";
    else if (gap < 0 && loose) kind = loose.ratio >= 2 ? "split" : "bonus";
    else if (thin || (locked && bar.volume === 0)) kind = "halt";
    else if (gap < 0 && gap >= -0.3) kind = "cash-or-right";
    else if (gap < 0) kind = "unmatched-large";
    else kind = thin ? "halt" : "news-or-data";
    out.push({
      symbol,
      time: bar.time,
      index: i,
      gapPct: Math.round(gap * 10000) / 100,
      prevClose: prev,
      open: bar.open,
      volume: bar.volume,
      priorAvgVolume: Math.round(priorAvg),
      factor: factor == null ? null : Math.round(factor * 10000) / 10000,
      matchedRatio: loose?.ratio ?? null,
      matchError: loose == null ? null : Math.round(loose.error * 10000) / 10000,
      kind,
      verified: verified.has(bar.time),
    });
  }
  return out;
}

/** Most recent unverified circuit-sized open gap still inside the 250-session window, or null. */
export function quarantineActive(symbol: string, bars: Bar[]): { time: string; gapPct: number } | null {
  const verified = exDatesFor(symbol);
  const last = bars.length - 1;
  const start = Math.max(1, last - QUARANTINE_SESSIONS + 1);
  for (let i = last; i >= start; i -= 1) {
    if (verified.has(bars[i].time)) continue;
    const prev = bars[i - 1].close;
    if (!(prev > 0) || !(bars[i].open > 0)) continue;
    const gap = (bars[i].open - prev) / prev;
    if (Math.abs(gap) > actionGapLimit(prev)) {
      return { time: bars[i].time, gapPct: Math.round(gap * 10000) / 100 };
    }
  }
  return null;
}
export type GapFlag = {
  symbol: string;
  time: string;
  gapPct: number;
  factor: number;
  matchedRatio: number;
  verified: boolean;
};

/**
 * Flags a down gap wider than 12% whose open/close factor matches a clean ratio.
 * Does not change prices. A verified json row is marked verified and is not a new candidate.
 */
export function flagCorporateGaps(symbol: string, bars: Bar[], threshold = 0.12): GapFlag[] {
  const verified = exDatesFor(symbol);
  const out: GapFlag[] = [];
  for (let i = 1; i < bars.length; i += 1) {
    const prev = bars[i - 1].close;
    if (!(prev > 0)) continue;
    const openGap = (bars[i].open - prev) / prev;
    if (openGap >= -threshold) continue;
    const openFactor = prev / bars[i].open;
    const closeFactor = bars[i].close > 0 ? prev / bars[i].close : openFactor;
    const openMatch = nearestClean(openFactor);
    const closeMatch = nearestClean(closeFactor);
    const matched = openMatch ?? closeMatch;
    if (matched == null) continue;
    const factor = openMatch != null ? openFactor : closeFactor;
    out.push({
      symbol,
      time: bars[i].time,
      gapPct: Math.round(openGap * 10000) / 100,
      factor: Math.round(factor * 10000) / 10000,
      matchedRatio: matched,
      verified: verified.has(bars[i].time),
    });
  }
  return out;
}
