import type { Bar } from "./bars.ts";
import { circuitFor, circuitPct } from "./circuit.ts";
import { buildDeskView } from "./desk-view.ts";
import { readElder } from "./elder.ts";
import { readRsiChart } from "./rsi-chart.ts";
import { karachiStamp } from "./time.ts";

export type IntradayPick = {
  symbol: string;
  name: string;
  sector: string;
  score: number;
  deskScore: number;
  price: number;
  changePct: number;
  volume: number;
  /** Percent left before the ordinary PSX circuit. */
  roomPct: number;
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
  previous: number;
  high: number | null;
  changePct: number;
  volume: number;
};

function aliases(symbol: string): string[] {
  if (symbol.endsWith("XD") && symbol.length > 2) return [symbol, symbol.slice(0, -2)];
  return [symbol, `${symbol}XD`];
}

function atUpperCap(quote: LiveSide, date: string): boolean {
  if (!(quote.previous > 0) || quote.high == null) return false;
  const width = circuitFor(date, quote.previous);
  const slack = Math.max(0.01, quote.previous * 0.001);
  return quote.price >= quote.high - 0.009 && quote.price >= quote.previous + width - slack;
}

/**
 * Names that can still be bought for today's upside.
 * The 17:00 scan supplies the daily read. The live print only checks that the
 * name is trading, is not dumped, and still has room under the ordinary PSX circuit.
 * One long vote is enough: scanner, swing desk, or RSI. At most ten.
 */
export function rankIntradayUpside(rows: ScanSide[], items: { symbol: string; bars: Bar[] }[], live: LiveSide[]): IntradayPick[] {
  const barsOf = new Map<string, Bar[]>();
  for (const item of items) {
    if (item.bars.length < 30) continue;
    for (const name of aliases(item.symbol)) barsOf.set(name, item.bars);
  }
  const liveOf = new Map<string, LiveSide>();
  for (const quote of live) {
    for (const name of aliases(quote.symbol)) if (!liveOf.has(name)) liveOf.set(name, quote);
  }
  const today = karachiStamp().ymd;
  const picks: (IntradayPick & { chance: number })[] = [];
  for (const row of rows) {
    if (row.bias === "SHORT") continue;
    const quote = liveOf.get(row.symbol);
    if (!quote || !(quote.price > 0) || quote.volume <= 0) continue;
    if (quote.changePct <= -2) continue;
    if (atUpperCap(quote, today)) continue;
    const base = quote.previous > 0 ? quote.previous : row.close;
    const roomPct = base > 0 ? ((base + circuitFor(today, base) - quote.price) / quote.price) * 100 : 0;
    if (roomPct < 1.5) continue;
    const bars = barsOf.get(row.symbol);
    if (!bars) continue;
    const desk = buildDeskView(bars, row.close);
    const chart = readRsiChart(row.symbol, row.name, bars);
    if (chart?.status === "Weak") continue;
    if (desk?.direction === "SHORT" && row.bias !== "LONG") continue;
    const scanLong = row.bias === "LONG";
    const deskLong = desk?.direction === "LONG";
    const rsiLong = chart?.status === "Long";
    if (!scanLong && !deskLong && !rsiLong) continue;
    let chance = 0;
    if (scanLong) chance += 3;
    if (deskLong) chance += 3;
    if (rsiLong) chance += 4;
    else if (chart?.status === "Waiting") chance += 1;
    if (quote.changePct >= 0 && quote.changePct <= 3.5) chance += 2;
    else if (quote.changePct > 3.5 && quote.changePct <= 5.5) chance += 1;
    if (roomPct >= 3) chance += 2;
    picks.push({
      symbol: row.symbol,
      name: row.name,
      sector: row.sector,
      score: row.score,
      deskScore: desk?.score ?? 0,
      price: quote.price,
      changePct: quote.changePct,
      volume: quote.volume,
      roomPct,
      chance,
    });
  }
  picks.sort((a, b) => b.chance - a.chance || b.roomPct - a.roomPct || b.volume - a.volume || a.symbol.localeCompare(b.symbol));
  return picks.slice(0, 10).map(({ chance: _chance, ...pick }) => pick);
}

export type NextDayCap = { symbol: string; why: string };

function capStreak(bars: Bar[]): number {
  let streak = 0;
  for (let i = bars.length - 1; i >= 1; i -= 1) {
    if (!nearCap(bars, i)) break;
    streak += 1;
  }
  return streak;
}

function nearCap(bars: Bar[], index: number): boolean {
  const bar = bars[index];
  const prev = bars[index - 1];
  if (!bar || !prev || !(prev.close > 0)) return false;
  const width = circuitFor(bar.time, prev.close);
  return bar.close - prev.close >= width - Math.max(0.01, prev.close * 0.001);
}

/**
 * Five names, after the 17:00 close, that can still print the next upper cap.
 * A name has to close near its high, avoid a third straight lock and a volume
 * blow-off, and pick up at least two long votes from the scanner, swing desk,
 * RSI chart, and Elder. Symbols only. The list is not padded.
 */
export function rankNextDayCaps(rows: ScanSide[], items: { symbol: string; name?: string; bars: Bar[] }[]): NextDayCap[] {
  const barsOf = new Map<string, { name: string; bars: Bar[] }>();
  for (const item of items) {
    if (item.bars.length < 40) continue;
    for (const name of aliases(item.symbol)) barsOf.set(name, { name: item.name || item.symbol, bars: item.bars });
  }
  const scored: { symbol: string; score: number; why: string }[] = [];
  for (const row of rows) {
    if (row.bias === "SHORT") continue;
    const found = barsOf.get(row.symbol);
    if (!found) continue;
    const bars = found.bars;
    const last = bars[bars.length - 1]!;
    const prev = bars[bars.length - 2]!;
    if (!(prev.close > 0) || !(last.close > prev.close)) continue;
    const day = (last.close - prev.close) / prev.close;
    const legal = circuitPct(last.time);
    if (day > legal + 0.03) continue;
    const range = last.high - last.low;
    const closeLoc = range > 0 ? (last.close - last.low) / range : 0.5;
    if (closeLoc < 0.62) continue;
    const locks = capStreak(bars);
    if (locks >= 3) continue;
    const prior = bars.slice(-21, -1);
    let avg = 0;
    for (const bar of prior) avg += bar.volume;
    avg = prior.length > 0 ? avg / prior.length : 0;
    const rel = avg > 0 ? last.volume / avg : 1;
    const locked = nearCap(bars, bars.length - 1);
    if (rel > 4) continue;
    if (!locked && rel < 0.7) continue;
    const chart = readRsiChart(row.symbol, found.name, bars);
    if (!chart || chart.status === "Weak") continue;
    const desk = buildDeskView(bars, row.close);
    if (desk?.direction === "SHORT") continue;
    const elder = readElder(row.symbol, found.name, bars);
    const votes = [row.bias === "LONG", desk?.direction === "LONG", chart.status === "Long", elder?.long === true].filter(Boolean).length;
    if (votes < 2) continue;
    let score = closeLoc * 20 + votes * 12;
    if (locked && locks === 1) score += 18;
    else if (day >= 0.02 && day < legal - 0.001) score += 16;
    else score += 6;
    if (rel >= 1.1 && rel <= 2.6) score += 12;
    else if (rel >= 0.7 && rel <= 3.5) score += 5;
    if (row.bias === "LONG") score += Math.min(row.score, 80) / 10;
    if (desk?.band === "actionable") score += 8;
    if (chart.ema20 != null && last.close > chart.ema20) score += 6;
    if (chart.ema20 != null && chart.ema62 != null && chart.ema20 > chart.ema62) score += 4;
    const named = [
      row.bias === "LONG" ? "scanner" : "",
      desk?.direction === "LONG" ? "swing desk" : "",
      chart.status === "Long" ? "RSI" : chart.status === "Waiting" ? "RSI still waiting" : "",
      elder?.long === true ? "Elder" : "",
    ].filter(Boolean);
    const closeNote = locked
      ? locks <= 1
        ? "Closed on the upper cap once, so a second day is still allowed."
        : "Closed on the cap, and it is not a third straight lock."
      : `Closed near the high, up ${(day * 100).toFixed(1)}% and still short of the circuit.`;
    const volumeNote = rel >= 1.1 && rel <= 2.6 ? "Volume was firmer than usual, not a blow-off." : rel > 2.6 ? "Volume was heavy, but not a blow-off." : "Volume stayed orderly.";
    const voteNote = named.length > 0 ? `${named.join(", ")} point long.` : "";
    const why = [closeNote, volumeNote, voteNote].filter(Boolean).join(" ");
    scored.push({ symbol: row.symbol, score, why });
  }
  scored.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
  return scored.slice(0, 5).map(({ symbol, why }) => ({ symbol, why }));
}
