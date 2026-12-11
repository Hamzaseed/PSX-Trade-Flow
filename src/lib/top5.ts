import type { Bar } from "./bars.ts";
import { buildDeskView } from "./desk-view.ts";
import { readRsiChart, type RsiStatus } from "./rsi-chart.ts";

export type TopPick = {
  symbol: string;
  name: string;
  sector: string;
  close: number;
  livePrice: number | null;
  side: "LONG" | "SHORT";
  scanScore: number;
  deskScore: number;
  liveChangePct: number | null;
  /** 3 when live also closed up, otherwise scanner and desk only. */
  votes: 2 | 3;
  /** Waiting or Long. Weak is dropped before the list is filled. */
  rsiStatus: RsiStatus;
  ema20: number | null;
  ema62: number | null;
  rsi: number | null;
  stochRsiK: number | null;
  stochRsiD: number | null;
  stochK: number | null;
  stochD: number | null;
  macd: number | null;
  /** One line merged from the scanner, the swing desk, live, and the RSI chart. */
  blend: string;
};

type ScanSide = {
  symbol: string;
  name: string;
  sector: string;
  close: number;
  bias: string;
  score: number;
};

type LiveSide = {
  symbol: string;
  price: number;
  changePct: number;
};

function aliases(symbol: string): string[] {
  if (symbol.endsWith("XD") && symbol.length > 2) return [symbol, symbol.slice(0, -2)];
  return [symbol, `${symbol}XD`];
}

function nextDayScore(side: "LONG" | "SHORT", bars: Bar[], rsi: number | null, ema20: number | null, ema62: number | null, band: string): number {
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2];
  if (!last || !prev || prev.close <= 0) return 0;
  const day = (last.close - prev.close) / prev.close;
  const range = last.high - last.low;
  const closeLoc = range > 0 ? (last.close - last.low) / range : 0.5;
  const held = side === "LONG" ? closeLoc : 1 - closeLoc;
  let score = held * 30;
  if (rsi != null) {
    const sweet = side === "LONG" ? rsi >= 48 && rsi <= 68 : rsi >= 32 && rsi <= 52;
    const tradable = side === "LONG" ? rsi >= 42 && rsi <= 72 : rsi >= 28 && rsi <= 58;
    score += sweet ? 20 : tradable ? 8 : 0;
  }
  const spent = side === "LONG" ? day : -day;
  if (spent >= 0.003 && spent <= 0.045) score += 15;
  else if (spent > -0.01 && spent < 0.003) score += 8;
  let avg = 0;
  const from = Math.max(0, bars.length - 21);
  const prior = bars.slice(from, -1);
  for (const bar of prior) avg += bar.volume;
  avg = prior.length > 0 ? avg / prior.length : 0;
  const rel = avg > 0 ? last.volume / avg : 1;
  if (rel >= 1 && rel <= 2.5) score += 15;
  else if (rel >= 0.7 && rel < 4) score += 6;
  const stacked =
    side === "LONG"
      ? ema20 != null && ema62 != null && last.close > ema20 && ema20 > ema62
      : ema20 != null && ema62 != null && last.close < ema20 && ema20 < ema62;
  if (stacked) score += 10;
  if (band === "actionable") score += 10;
  else if (band === "watch") score += 5;
  return score;
}

function readyForNextDay(side: "LONG" | "SHORT", bars: Bar[]): boolean {
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2];
  if (!last || !prev || prev.close <= 0) return false;
  const day = (last.close - prev.close) / prev.close;
  const range = last.high - last.low;
  const closeLoc = range > 0 ? (last.close - last.low) / range : 0.5;
  if (side === "LONG" && (day <= -0.015 || day >= 0.065 || closeLoc < 0.25)) return false;
  if (side === "SHORT" && (day >= 0.015 || day <= -0.065 || closeLoc > 0.75)) return false;
  return true;
}

function blendOf(side: "LONG" | "SHORT", scan: number, deskScore: number, band: string, live: number | null, votes: 2 | 3, rsiStatus: RsiStatus, rsi: number | null, macd: number | null): string {
  const word = side === "SHORT" ? "short" : "long";
  const liveBit =
    live == null ? "Live has no print yet." : side === "SHORT" ? (live < 0 ? `Live is down ${live.toFixed(2)}%.` : "Live is flat.") : live > 0 ? `Live is up ${live.toFixed(2)}%.` : "Live is flat.";
  const agree =
    votes === 3
      ? `Scanner, swing desk, and live all point ${word}.`
      : `Scanner and swing desk agree ${word}. Live has not added the third vote.`;
  const rsiBit = `RSI chart is ${rsiStatus}${rsi == null ? "" : `, RSI ${rsi.toFixed(1)}`}${macd == null ? "" : `, MACD ${macd.toFixed(2)}`}.`;
  return `${agree} Scanner ${scan}, desk ${deskScore} (${band}). ${liveBit} ${rsiBit}`;
}

function rankSide(side: "LONG" | "SHORT", rows: ScanSide[], items: { symbol: string; bars: Bar[] }[], live: LiveSide[]): TopPick[] {
  const barsOf = new Map<string, Bar[]>();
  for (const item of items) {
    if (item.bars.length < 30) continue;
    for (const name of aliases(item.symbol)) barsOf.set(name, item.bars);
  }
  const liveOf = new Map<string, LiveSide>();
  for (const quote of live) {
    for (const name of aliases(quote.symbol)) if (!liveOf.has(name)) liveOf.set(name, quote);
  }
  const picks: (TopPick & { gap: number; next: number })[] = [];
  for (const row of rows) {
    if (row.bias !== side) continue;
    const bars = barsOf.get(row.symbol);
    if (!bars) continue;
    const quote = liveOf.get(row.symbol);
    const desk = buildDeskView(bars, row.close);
    if (!desk || desk.direction !== side) continue;
    const chart = readRsiChart(row.symbol, row.name, bars);
    if (!chart) continue;
    if (side === "LONG" && chart.status === "Weak") continue;
    if (side === "SHORT" && chart.status === "Long") continue;
    if (!readyForNextDay(side, bars)) continue;
    const votes: 2 | 3 = quote && (side === "LONG" ? quote.changePct > 0 : quote.changePct < 0) ? 3 : 2;
    const next = nextDayScore(side, bars, chart.rsi, chart.ema20, chart.ema62, desk.band);
    picks.push({
      symbol: row.symbol,
      name: row.name,
      sector: row.sector,
      close: row.close,
      livePrice: quote && quote.price > 0 ? quote.price : null,
      side,
      scanScore: row.score,
      deskScore: desk.score,
      liveChangePct: quote ? quote.changePct : null,
      votes,
      rsiStatus: chart.status,
      ema20: chart.ema20,
      ema62: chart.ema62,
      rsi: chart.rsi,
      stochRsiK: chart.stochRsiK,
      stochRsiD: chart.stochRsiD,
      stochK: chart.stochK,
      stochD: chart.stochD,
      macd: chart.macd,
      blend: blendOf(side, row.score, desk.score, desk.band, quote ? quote.changePct : null, votes, chart.status, chart.rsi, chart.macd),
      gap: Math.abs(row.score - desk.score),
      next,
    });
  }
  picks.sort(
    (a, b) =>
      b.next - a.next ||
      Number(side === "SHORT" ? b.rsiStatus === "Weak" : b.rsiStatus === "Long") -
        Number(side === "SHORT" ? a.rsiStatus === "Weak" : a.rsiStatus === "Long") ||
      b.scanScore + b.deskScore - (a.scanScore + a.deskScore) ||
      a.gap - b.gap ||
      a.symbol.localeCompare(b.symbol),
  );
  return picks.slice(0, 10).map(({ gap: _gap, next: _next, ...pick }) => pick);
}

/** LONG names where the scanner and the swing desk agree, and the RSI chart is not Weak. At most ten. */
export function rankTopLong(rows: ScanSide[], items: { symbol: string; bars: Bar[] }[], live: LiveSide[]): TopPick[] {
  return rankSide("LONG", rows, items, live);
}

/** SHORT names where the scanner and the swing desk agree, and the RSI chart is not Long. At most ten. */
export function rankTopShort(rows: ScanSide[], items: { symbol: string; bars: Bar[] }[], live: LiveSide[]): TopPick[] {
  return rankSide("SHORT", rows, items, live);
}
