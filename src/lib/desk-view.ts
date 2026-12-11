import type { Bar } from "./bars.ts";
import { atr, ema } from "./scan.ts";

export type DeskLevel = {
  price: number;
  role: "support" | "resistance";
  source: "swing" | "value";
  touches: number;
  recent: boolean;
};

export type DeskView = {
  asOf: string;
  volume: number;
  direction: "LONG" | "SHORT" | "NONE";
  score: number;
  band: "actionable" | "watch" | "weak" | "none";
  reason: string;
  note: string;
  entryLow: number | null;
  entryHigh: number | null;
  stop: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  rr: number | null;
  parts: { ema: number; vwap: number; profile: number; structure: number; rr: number; volume: number; data: number };
  ema: { e9: number | null; e21: number | null; e50: number | null; e200: number | null; stack: string };
  vwap: number | null;
  vwapSide: string;
  profile: { poc: number | null; vah: number | null; val: number | null };
  relativeVolume: number | null;
  levels: DeskLevel[];
  chart: { date: string; close: number }[];
  golden: GoldenZone | null;
};

export type GoldenZone = {
  origin: number;
  extreme: number;
  mid: number;
  pocket: number;
  deep: number;
  retrace: number;
  state: "early" | "in" | "deep" | "broken";
  confluence: boolean;
  awayPct: number;
};

const PARTS = [
  { key: "ema", label: "EMA alignment", max: 20 },
  { key: "vwap", label: "Anchored VWAP", max: 15 },
  { key: "profile", label: "Volume profile", max: 15 },
  { key: "structure", label: "Swing structure", max: 15 },
  { key: "rr", label: "Reward to risk", max: 15 },
  { key: "volume", label: "Volume and liquidity", max: 10 },
  { key: "data", label: "Data confidence", max: 10 },
] as const;

export const DESK_PARTS = PARTS;

function last(values: (number | null)[]): number | null {
  for (let i = values.length - 1; i >= 0; i -= 1) {
    if (values[i] != null) return values[i];
  }
  return null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function anchoredVwap(bars: Bar[]): number | null {
  let month = "";
  let pv = 0;
  let vol = 0;
  for (const bar of bars) {
    const key = bar.time.slice(0, 7);
    if (key !== month) {
      month = key;
      pv = 0;
      vol = 0;
    }
    const typical = (bar.high + bar.low + bar.close) / 3;
    pv += typical * bar.volume;
    vol += bar.volume;
  }
  return vol > 0 ? pv / vol : null;
}

function profile(bars: Bar[]): { poc: number | null; vah: number | null; val: number | null } {
  const view = bars.slice(-200);
  if (view.length < 20) return { poc: null, vah: null, val: null };
  const lo = Math.min(...view.map((b) => b.low));
  const hi = Math.max(...view.map((b) => b.high));
  if (!(hi > lo)) return { poc: null, vah: null, val: null };
  const bins = 24;
  const size = (hi - lo) / bins;
  const vol = Array.from({ length: bins }, () => 0);
  for (const bar of view) {
    const low = Math.min(bar.low, bar.high);
    const high = Math.max(bar.low, bar.high);
    let from = Math.floor((low - lo) / size);
    let to = Math.floor((high - lo) / size);
    if (from < 0) from = 0;
    if (to >= bins) to = bins - 1;
    if (from > to) from = to;
    const each = bar.volume / (to - from + 1);
    for (let i = from; i <= to; i += 1) vol[i] += each;
  }
  let poc = 0;
  for (let i = 1; i < bins; i += 1) if (vol[i] > vol[poc]) poc = i;
  const total = vol.reduce((sum, n) => sum + n, 0);
  let used = vol[poc];
  let left = poc;
  let right = poc;
  while (used < total * 0.7 && (left > 0 || right < bins - 1)) {
    const nextL = left > 0 ? vol[left - 1] : -1;
    const nextR = right < bins - 1 ? vol[right + 1] : -1;
    if (nextR >= nextL) {
      right += 1;
      used += vol[right];
    } else {
      left -= 1;
      used += vol[left];
    }
  }
  return {
    poc: lo + (poc + 0.5) * size,
    vah: lo + (right + 1) * size,
    val: lo + left * size,
  };
}

function swingLevels(bars: Bar[], price: number): DeskLevel[] {
  const window = bars.slice(-180);
  const atr = averageRange(window) || price * 0.02;
  const gap = Math.max(atr * 0.5, price * 0.008);
  const major = pivots(window, 5, 5);
  const recentStart = Math.max(0, window.length - 80);
  const active = pivots(window.slice(recentStart), 3, 3).map((point) => ({ ...point, index: point.index + recentStart }));
  const seeds = major.length + active.length > 0 ? [...major, ...active] : pivots(window, 2, 2);
  const highs = seeds.filter((point) => point.kind === "high" && point.price > price * 1.002);
  const lows = seeds.filter((point) => point.kind === "low" && point.price < price * 0.998);
  const near = (level: number) => Math.abs(level - price) / price <= 0.12 || Math.abs(level - price) <= atr * 5;
  return [...cluster(highs, "resistance", price, gap, window.length, near), ...cluster(lows, "support", price, gap, window.length, near)];
}

function averageRange(bars: Bar[]): number {
  const slice = bars.slice(-14);
  if (slice.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < slice.length; i += 1) {
    const bar = slice[i]!;
    const prev = i === 0 ? bar.close : slice[i - 1]!.close;
    sum += Math.max(bar.high - bar.low, Math.abs(bar.high - prev), Math.abs(bar.low - prev));
  }
  return sum / slice.length;
}

function pivots(bars: Bar[], left: number, right: number): { price: number; kind: "high" | "low"; index: number }[] {
  const found: { price: number; kind: "high" | "low"; index: number }[] = [];
  for (let i = left; i < bars.length - right; i += 1) {
    const bar = bars[i]!;
    let swingHigh = true;
    let swingLow = true;
    for (let j = i - left; j <= i + right; j += 1) {
      if (j === i) continue;
      if (bars[j]!.high > bar.high) swingHigh = false;
      if (bars[j]!.low < bar.low) swingLow = false;
    }
    if (swingHigh) found.push({ price: bar.high, kind: "high", index: i });
    if (swingLow) found.push({ price: bar.low, kind: "low", index: i });
  }
  return found;
}

function cluster(
  hits: { price: number; index: number }[],
  role: DeskLevel["role"],
  price: number,
  gap: number,
  length: number,
  near: (level: number) => boolean,
): DeskLevel[] {
  const sorted = [...hits].sort((a, b) => a.price - b.price);
  const groups: { price: number; index: number }[][] = [];
  for (const hit of sorted) {
    const group = groups[groups.length - 1];
    const anchor = group ? group.reduce((sum, item) => sum + item.price, 0) / group.length : 0;
    if (!group || Math.abs(hit.price - anchor) > gap) groups.push([hit]);
    else group.push(hit);
  }
  return groups
    .map((group) => {
      const level = group.reduce((sum, item) => sum + item.price, 0) / group.length;
      const newest = Math.max(...group.map((item) => item.index));
      return {
        price: round2(level),
        role,
        source: "swing" as const,
        touches: group.length,
        recent: length - 1 - newest <= 40,
      };
    })
    .filter((level) => near(level.price))
    .sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price) || b.touches - a.touches)
    .slice(0, 3);
}

function goldenZone(bars: Bar[], price: number, direction: DeskView["direction"], levels: DeskLevel[]): GoldenZone | null {
  const side: "LONG" | "SHORT" =
    direction === "SHORT" ? "SHORT" : direction === "LONG" ? "LONG" : lastImpulseSide(bars);
  const window = bars.slice(-160);
  if (window.length < 20) return null;
  const points = pivots(window, 4, 4);
  if (side === "LONG") {
    let extremeAt = window.length - 1;
    let extreme = window[extremeAt]!.high;
    const from = Math.max(0, window.length - 40);
    for (let i = from; i < window.length; i += 1) {
      if (window[i]!.high >= extreme) {
        extreme = window[i]!.high;
        extremeAt = i;
      }
    }
    const origins = points.filter((point) => point.kind === "low" && point.index < extremeAt - 2);
    const origin = origins.slice(-6).reduce<{ price: number; index: number } | null>((best, point) => (!best || point.price < best.price ? point : best), null);
    if (!origin || extreme - origin.price < price * 0.04 || price > extreme * 1.015) return null;
    const span = extreme - origin.price;
    const mid = extreme - span * 0.5;
    const pocket = extreme - span * 0.618;
    const deep = extreme - span * 0.786;
    const retrace = (extreme - price) / span;
    const state = retrace < 0.5 ? "early" : retrace <= 0.618 ? "in" : retrace <= 0.786 ? "deep" : "broken";
    const confluence = levels.some((level) => level.role === "support" && level.price <= mid && level.price >= deep);
    const edge = state === "early" ? mid : state === "broken" ? deep : price;
    return { origin: round2(origin.price), extreme: round2(extreme), mid: round2(mid), pocket: round2(pocket), deep: round2(deep), retrace, state, confluence, awayPct: Math.abs(edge - price) / price * 100 };
  }
  let extremeAt = window.length - 1;
  let extreme = window[extremeAt]!.low;
  const from = Math.max(0, window.length - 40);
  for (let i = from; i < window.length; i += 1) {
    if (window[i]!.low <= extreme) {
      extreme = window[i]!.low;
      extremeAt = i;
    }
  }
  const origins = points.filter((point) => point.kind === "high" && point.index < extremeAt - 2);
  const origin = origins.slice(-6).reduce<{ price: number; index: number } | null>((best, point) => (!best || point.price > best.price ? point : best), null);
  if (!origin || origin.price - extreme < price * 0.04 || price < extreme * 0.985) return null;
  const span = origin.price - extreme;
  const mid = extreme + span * 0.5;
  const pocket = extreme + span * 0.618;
  const deep = extreme + span * 0.786;
  const retrace = (price - extreme) / span;
  const state = retrace < 0.5 ? "early" : retrace <= 0.618 ? "in" : retrace <= 0.786 ? "deep" : "broken";
  const confluence = levels.some((level) => level.role === "resistance" && level.price >= mid && level.price <= deep);
  const edge = state === "early" ? mid : state === "broken" ? deep : price;
  return { origin: round2(origin.price), extreme: round2(extreme), mid: round2(mid), pocket: round2(pocket), deep: round2(deep), retrace, state, confluence, awayPct: Math.abs(edge - price) / price * 100 };
}

function lastImpulseSide(bars: Bar[]): "LONG" | "SHORT" {
  const window = bars.slice(-80);
  const points = pivots(window, 4, 4);
  const high = [...points].reverse().find((point) => point.kind === "high");
  const low = [...points].reverse().find((point) => point.kind === "low");
  if (high && low) return high.index > low.index ? "LONG" : "SHORT";
  const last = window[window.length - 1]!.close;
  const first = window[0]!.close;
  return last >= first ? "LONG" : "SHORT";
}

export function buildDeskView(bars: Bar[], livePrice: number): DeskView | null {
  if (bars.length < 30) return null;
  const closes = bars.map((bar) => bar.close);
  const e9 = last(ema(closes, 9));
  const e21 = last(ema(closes, 21));
  const e50 = last(ema(closes, 50));
  const e200 = last(ema(closes, 200));
  const vwap = anchoredVwap(bars);
  const shape = profile(bars);
  const price = livePrice > 0 ? livePrice : bars[bars.length - 1]!.close;
  const lastBar = bars[bars.length - 1]!;
  const avg20 = bars.slice(-20).reduce((sum, bar) => sum + bar.volume, 0) / Math.min(20, bars.length);
  const relativeVolume = avg20 > 0 ? lastBar.volume / avg20 : null;
  const wilder = atr(bars, 14);
  const atrNow = wilder[bars.length - 1] ?? (averageRange(bars.slice(-14)) || price * 0.02);

  const longStack = [price, e9, e21, e50, e200].every((n, i, arr) => i === 0 || (n != null && arr[i - 1] != null && n <= arr[i - 1]!));
  const shortStack = [price, e9, e21, e50, e200].every((n, i, arr) => i === 0 || (n != null && arr[i - 1] != null && n >= arr[i - 1]!));
  let direction: DeskView["direction"] = "NONE";
  if (shortStack || (e21 != null && price < e21 && vwap != null && price < vwap)) direction = "SHORT";
  else if (longStack || (e21 != null && price > e21 && vwap != null && price > vwap)) direction = "LONG";

  const levels = swingLevels(bars, price);
  const zoneGap = Math.max(averageRange(bars.slice(-14)) * 0.5, price * 0.008);
  const absorb = (levelPrice: number | null, role: DeskLevel["role"]) => {
    if (levelPrice == null || !(levelPrice > 0)) return;
    if (role === "resistance" && levelPrice <= price) return;
    if (role === "support" && levelPrice >= price) return;
    const nearLevel = levels.find((level) => level.role === role && Math.abs(level.price - levelPrice) <= zoneGap);
    if (nearLevel) {
      nearLevel.touches += 1;
      return;
    }
    if (Math.abs(levelPrice - price) / price > 0.12) return;
    levels.push({ price: round2(levelPrice), role, source: "value", touches: 1, recent: true });
  };
  absorb(shape.vah, "resistance");
  absorb(shape.val, "support");
  const resistance = levels.filter((level) => level.role === "resistance").sort((a, b) => a.price - b.price);
  const support = levels.filter((level) => level.role === "support").sort((a, b) => b.price - a.price);

  const cushion = Math.max(atrNow * 0.15, price * 0.003);
  const overhead = [e9, e21, e50, e200, vwap].filter((n): n is number => n != null && n > price);
  const underfoot = [e9, e21, e50, e200, vwap].filter((n): n is number => n != null && n < price);

  let entryLow: number | null = null;
  let entryHigh: number | null = null;
  let stop: number | null = null;
  if (direction === "SHORT") {
    const zoneHigh = overhead.length ? Math.min(...overhead) : price * 1.005;
    entryLow = price;
    entryHigh = zoneHigh;
    const stackTop = overhead.length ? Math.max(...overhead) : zoneHigh;
    const nearSwing = resistance.find((level) => level.price > zoneHigh && level.price <= price * 1.12);
    let stopBase = Math.max(stackTop, nearSwing?.price ?? 0);
    const cap = price * 1.14;
    if (stopBase > cap) stopBase = Math.max(zoneHigh, Math.min(stackTop, cap));
    stop = stopBase + cushion;
  } else if (direction === "LONG") {
    const zoneLow = underfoot.length ? Math.max(...underfoot) : price * 0.995;
    entryHigh = price;
    entryLow = zoneLow;
    const stackFloor = underfoot.length ? Math.min(...underfoot) : zoneLow;
    const nearSwing = support.find((level) => level.price < zoneLow && level.price >= price * 0.88);
    let stopBase = Math.min(stackFloor, nearSwing?.price ?? stackFloor);
    const floor = price * 0.86;
    if (stopBase < floor) stopBase = Math.min(zoneLow, Math.max(stackFloor, floor));
    stop = stopBase - cushion;
  }
  const risk =
    entryLow != null && entryHigh != null && stop != null ? Math.abs(stop - (direction === "SHORT" ? entryHigh : entryLow)) : null;
  const project = (mult: number) => {
    if (risk == null || risk <= 0 || entryLow == null || entryHigh == null) return null;
    const raw = direction === "SHORT" ? entryLow - risk * mult : entryHigh + risk * mult;
    return raw > 0 ? raw : null;
  };
  const tp1 = project(1);
  const tp2 = project(2);
  const tp3 = project(3);
  const rr =
    tp2 != null && risk != null && risk > 0 && entryLow != null && entryHigh != null
      ? Math.abs((direction === "SHORT" ? entryLow : entryHigh) - tp2) / risk
      : null;

  const emaPoints = longStack || shortStack ? 20 : [e9, e21, e50, e200].filter((n) => n != null).length >= 3 ? 12 : 6;
  const vwapPoints = vwap == null ? 0 : (direction === "SHORT" && price < vwap) || (direction === "LONG" && price > vwap) ? 15 : 8;
  const profilePoints = shape.poc == null ? 0 : 15;
  const structurePoints = (direction === "SHORT" ? resistance.length : support.length) >= 2 ? 8 : 4;
  const rrPoints = rr == null ? 0 : rr >= 2 ? 15 : rr >= 1 ? 8 : 3;
  const volumePoints = relativeVolume == null ? 0 : relativeVolume >= 1.2 ? 10 : relativeVolume >= 0.6 ? 6 : 3;
  const dataPoints = bars.length >= 200 ? 10 : bars.length >= 120 ? 7 : 4;
  const parts = { ema: emaPoints, vwap: vwapPoints, profile: profilePoints, structure: structurePoints, rr: rrPoints, volume: volumePoints, data: dataPoints };
  const score = Object.values(parts).reduce((sum, n) => sum + n, 0);
  const band: DeskView["band"] = score >= 80 ? "actionable" : score >= 65 ? "watch" : score >= 45 ? "weak" : "none";
  const reason =
    band === "actionable"
      ? "The setup clears the checklist."
      : band === "watch"
        ? "The setup is valid, but the score is not high enough to call it actionable."
        : band === "weak"
          ? "The levels exist, but the score is weak."
          : "No trade. The daily structure does not line up.";
  const side = direction === "NONE" ? "FLAT" : direction;
  const zone = entryLow != null && entryHigh != null ? `${round2(Math.min(entryLow, entryHigh))}–${round2(Math.max(entryLow, entryHigh))}` : "no zone";
  const note = `${side} plan at ${round2(price)}. Entry zone is ${zone}${stop != null ? `, stop ${round2(stop)}` : ""}${tp1 != null ? `, TP1 ${round2(tp1)}` : ""}${tp2 != null ? `, TP2 ${round2(tp2)}` : ""}${tp3 != null ? `, TP3 ${round2(tp3)}` : ""}. ${reason}`;
  const stack = longStack ? "Aligned up" : shortStack ? "Aligned down" : "Mixed";
  const vwapSide = vwap == null ? "Anchored VWAP is not available" : price < vwap ? "Price accepted below anchored VWAP" : "Price accepted above anchored VWAP";

  return {
    asOf: lastBar.time,
    volume: lastBar.volume,
    direction,
    score,
    band,
    reason,
    note,
    entryLow: entryLow == null ? null : round2(Math.min(entryLow, entryHigh ?? entryLow)),
    entryHigh: entryHigh == null ? null : round2(Math.max(entryHigh, entryLow ?? entryHigh)),
    stop: stop == null ? null : round2(stop),
    tp1: tp1 == null ? null : round2(tp1),
    tp2: tp2 == null ? null : round2(tp2),
    tp3: tp3 == null ? null : round2(tp3),
    rr: rr == null ? null : Math.round(rr * 10) / 10,
    parts,
    ema: {
      e9: e9 == null ? null : round2(e9),
      e21: e21 == null ? null : round2(e21),
      e50: e50 == null ? null : round2(e50),
      e200: e200 == null ? null : round2(e200),
      stack,
    },
    vwap: vwap == null ? null : round2(vwap),
    vwapSide,
    profile: {
      poc: shape.poc == null ? null : round2(shape.poc),
      vah: shape.vah == null ? null : round2(shape.vah),
      val: shape.val == null ? null : round2(shape.val),
    },
    relativeVolume: relativeVolume == null ? null : Math.round(relativeVolume * 100) / 100,
    levels: [...resistance.slice(0, 4), ...support.slice(0, 4)].sort((a, b) => b.price - a.price),
    chart: bars.slice(-90).map((bar) => ({ date: bar.time, close: bar.close })),
    golden: goldenZone(bars, price, direction, levels),
  };
}
