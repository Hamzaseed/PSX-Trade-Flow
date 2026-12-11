import { useEffect, useMemo, useState } from "react";
import type { Bar } from "@/lib/bars";
import { formatInt, formatPx, formatR } from "@/lib/format";
import { getBenchmark } from "@/lib/psx.functions";

type NameBars = { symbol: string; name: string; sector: string; bars: Bar[] };

const WINDOW = 10;

function lastSessions(bars: Bar[], count: number) {
  return [...bars].sort((a, b) => a.time.localeCompare(b.time)).slice(-count);
}

function dayLabel(iso: string) {
  const date = new Date(`${iso}T12:00:00+05:00`);
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", weekday: "short", day: "numeric", month: "short" }).format(date);
}

function greedLabel(score: number) {
  if (score >= 75) return "Extreme greed";
  if (score >= 55) return "Greed";
  if (score >= 45) return "Neutral";
  return score >= 25 ? "Fear" : "Extreme fear";
}

export function WeeklyWrap({ benchmark, cached }: { benchmark: Bar[]; cached: NameBars[] }) {
  const [indexBars, setIndexBars] = useState<Bar[]>(benchmark);

  useEffect(() => {
    if (benchmark.length > 20) {
      setIndexBars(benchmark);
      return;
    }
    let stop = false;
    void getBenchmark()
      .then((next) => {
        if (!stop && next.bars.length > 0) setIndexBars(next.bars);
      })
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [benchmark]);

  const view = useMemo(() => buildWeek(indexBars, cached), [indexBars, cached]);
  if (!view) {
    return <p className="px-4 py-10 text-sm text-muted">Weekly history is still loading.</p>;
  }

  const stamp = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Karachi",
    weekday: "long",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date());

  return (
    <div className="min-h-0 flex-1 overflow-auto bg-bg px-3 py-3 text-fg sm:px-4">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-xs font-semibold tracking-[0.14em] text-up">
            WEEKLY CATCH-UP · {view.fromLabel} – {view.toLabel} · {view.sessions} trading days
          </p>
          <h2 className="text-2xl font-semibold">
            Market wrap <span className="text-up">Weekly catch-up</span>
          </h2>
        </div>
        <p className="rounded-full border border-[#d5e0e3] bg-white px-3 py-1 text-sm">{stamp}</p>
      </div>

      <section className="rounded-2xl bg-[#0e4a32] px-4 py-4 text-white">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold tracking-wide text-white/70">KSE-100 · {view.fromLabel} – {view.toLabel}</p>
            <p className="mt-1 font-mono text-4xl font-semibold">
              {formatPx(view.last)} <span className="text-base font-normal text-white/70">pts</span>
            </p>
            <p className={`mt-2 inline-flex rounded-full px-3 py-1 font-mono text-sm ${view.net >= 0 ? "bg-[#e7c56a] text-[#1a1408]" : "bg-[#ffd0d4] text-[#7a1420]"}`}>
              {view.net >= 0 ? "▲" : "▼"} {formatR(Math.abs(view.net))} ({view.netPct >= 0 ? "+" : ""}
              {formatR(view.netPct)}%)
            </p>
            <p className="mt-3 text-xs text-white/80">
              Net move over {view.sessions} trading days · {view.upDays} up, {view.downDays} down
            </p>
            <p className="text-xs text-white/70">
              Period high {formatInt(Math.round(view.high))} ({view.highDay}) · Period low {formatInt(Math.round(view.low))} ({view.lowDay})
            </p>
          </div>
        </div>
        <Spark points={view.closes.map((day) => day.close)} />
      </section>

      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Mini title="Net change" value={`${view.net >= 0 ? "+" : ""}${formatR(view.net)} pts`} note={`${view.netPct >= 0 ? "+" : ""}${formatR(view.netPct)}% over the period`} tone={view.net >= 0 ? "up" : "down"} />
        <Mini title="Best day" value={`${view.best.change >= 0 ? "+" : ""}${formatR(view.best.change)}`} note={`${view.best.label} (${view.best.changePct >= 0 ? "+" : ""}${formatR(view.best.changePct)}%)`} tone="up" />
        <Mini title="Worst day" value={formatR(view.worst.change)} note={`${view.worst.label} (${formatR(view.worst.changePct)}%)`} tone="down" />
        <Mini title="Trading days" value={String(view.sessions)} note={`${view.upDays} up · ${view.downDays} down`} tone="flat" />
      </div>

      <section className="mt-3 rounded-2xl border border-[#d5e0e3] bg-white p-4">
        <h3 className="text-sm font-semibold">Daily closes · KSE-100</h3>
        <CloseChart days={view.closes} />
      </section>

      <section className="mt-3 rounded-2xl border border-[#d5e0e3] bg-white p-4">
        <h3 className="text-sm font-semibold">Market breadth · advancers vs decliners</h3>
        {view.breadth.some((day) => day.up + day.down > 0) ? (
          <>
            <div className="mt-3 flex items-end gap-2 overflow-x-auto">
              {view.breadth.map((day) => {
                const top = Math.max(...view.breadth.map((item) => Math.max(item.up, item.down)), 1);
                return (
                  <div key={day.time} className="flex min-w-16 flex-1 flex-col items-center">
                    <div className="flex items-end gap-1">
                      <Bar h={(day.up / top) * 100} color="#148f4a" label={String(day.up)} />
                      <Bar h={(day.down / top) * 100} color="#d23b4a" label={String(day.down)} />
                    </div>
                    <p className="mt-1 text-center text-xs text-muted">{day.label}</p>
                  </div>
                );
              })}
            </div>
            <p className="mt-2 text-xs text-muted">
              From {view.names} scanned names · {formatInt(view.advanceSum)} advances · {formatInt(view.declineSum)} declines
            </p>
          </>
        ) : (
          <p className="mt-2 text-sm text-muted">Breadth fills after the evening scan has saved daily history.</p>
        )}
      </section>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <section className="rounded-2xl border border-[#d5e0e3] bg-white p-4">
          <h3 className="text-sm font-semibold">Fear and greed · this app's read</h3>
          <Gauge score={view.greed} />
          <p className="text-center text-xs text-muted">Not an official PSX index. Built from breadth and the KSE-100 move.</p>
        </section>
        <section className="rounded-2xl border border-[#d5e0e3] bg-white p-4">
          <h3 className="text-sm font-semibold">Daily turnover · million shares</h3>
          {view.breadth.some((day) => day.volume > 0) ? (
            <div className="mt-3 flex items-end gap-2 overflow-x-auto">
              {view.breadth.map((day) => {
                const top = Math.max(...view.breadth.map((item) => item.volume), 1);
                return (
                  <div key={day.time} className="flex min-w-12 flex-1 flex-col items-center">
                    <p className="font-mono text-xs text-up">{(day.volume / 1e6).toFixed(0)}</p>
                    <div className="mt-1 w-full max-w-8 rounded-t bg-up" style={{ height: `${Math.max(8, (day.volume / top) * 120)}px` }} />
                    <p className="mt-1 text-center text-xs text-muted">{day.short}</p>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted">Turnover fills after the evening scan.</p>
          )}
        </section>
      </div>

      <section className="mt-3 rounded-2xl border border-[#d5e0e3] bg-white p-4">
        <h3 className="text-sm font-semibold">Period movers · price change, not official index points</h3>
        <div className="mt-3 grid gap-4 lg:grid-cols-2">
          <MoverSide title="Added" rows={view.gainers} up />
          <MoverSide title="Dragged" rows={view.losers} up={false} />
        </div>
      </section>
      <p className="mt-3 text-xs text-muted">KSE-100 closes are the benchmark series. Breadth, turnover and movers use saved daily bars. Not investment advice.</p>
    </div>
  );
}

function buildWeek(indexBars: Bar[], cached: NameBars[]) {
  const days = lastSessions(indexBars, WINDOW);
  if (days.length < 2) return null;
  const first = days[0];
  const last = days[days.length - 1];
  const net = last.close - first.close;
  const netPct = first.close ? (net / first.close) * 100 : 0;
  const changes = days.slice(1).map((bar, index) => {
    const prev = days[index];
    const change = bar.close - prev.close;
    return {
      time: bar.time,
      close: bar.close,
      change,
      changePct: prev.close ? (change / prev.close) * 100 : 0,
      label: dayLabel(bar.time),
    };
  });
  const best = [...changes].sort((a, b) => b.change - a.change)[0];
  const worst = [...changes].sort((a, b) => a.change - b.change)[0];
  const highBar = [...days].sort((a, b) => b.high - a.high)[0];
  const lowBar = [...days].sort((a, b) => a.low - b.low)[0];
  const byDay = new Map<string, { up: number; down: number; flat: number; volume: number }>();
  for (const bar of days) byDay.set(bar.time, { up: 0, down: 0, flat: 0, volume: 0 });
  const movers: { symbol: string; pct: number }[] = [];
  let names = 0;
  for (const item of cached) {
    const slice = lastSessions(item.bars, WINDOW).filter((bar) => byDay.has(bar.time));
    if (slice.length < 2) continue;
    names += 1;
    for (let i = 1; i < slice.length; i += 1) {
      const bucket = byDay.get(slice[i].time);
      if (!bucket) continue;
      const delta = slice[i].close - slice[i - 1].close;
      if (delta > 0) bucket.up += 1;
      else if (delta < 0) bucket.down += 1;
      else bucket.flat += 1;
      bucket.volume += slice[i].volume;
    }
    const start = slice[0].close;
    const end = slice[slice.length - 1].close;
    if (start > 0) movers.push({ symbol: item.symbol, pct: ((end - start) / start) * 100 });
  }
  const breadth = days.slice(1).map((bar) => {
    const bucket = byDay.get(bar.time) ?? { up: 0, down: 0, flat: 0, volume: 0 };
    return { ...bucket, time: bar.time, label: dayLabel(bar.time), short: dayLabel(bar.time).split(" ").slice(1).join(" ") };
  });
  const advanceSum = breadth.reduce((sum, day) => sum + day.up, 0);
  const declineSum = breadth.reduce((sum, day) => sum + day.down, 0);
  const ratio = advanceSum + declineSum > 0 ? advanceSum / (advanceSum + declineSum) : 0.5;
  const greed = Math.max(0, Math.min(100, 50 + (ratio - 0.5) * 70 + netPct * 1.5));
  return {
    days: changes,
    closes: days.map((bar) => ({ time: bar.time, close: bar.close, label: dayLabel(bar.time) })),
    sessions: days.length,
    fromLabel: dayLabel(first.time),
    toLabel: dayLabel(last.time),
    last: last.close,
    net,
    netPct,
    upDays: changes.filter((day) => day.change > 0).length,
    downDays: changes.filter((day) => day.change < 0).length,
    high: highBar.high,
    low: lowBar.low,
    highDay: dayLabel(highBar.time),
    lowDay: dayLabel(lowBar.time),
    best,
    worst,
    breadth,
    names,
    advanceSum,
    declineSum,
    greed,
    gainers: movers.sort((a, b) => b.pct - a.pct).slice(0, 5),
    losers: [...movers].sort((a, b) => a.pct - b.pct).slice(0, 5),
  };
}

function Spark({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const coords = points.map((point, index) => {
    const x = (index / (points.length - 1)) * 100;
    const y = 28 - ((point - min) / span) * 22;
    return `${x},${y}`;
  });
  return (
    <svg viewBox="0 0 100 32" className="mt-4 h-16 w-full" aria-hidden="true">
      <polyline points={coords.join(" ")} fill="none" stroke="#e7c56a" strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function CloseChart({ days }: { days: { label: string; close: number }[] }) {
  const min = Math.min(...days.map((day) => day.close));
  const max = Math.max(...days.map((day) => day.close));
  const span = max - min || 1;
  const coords = days.map((day, index) => {
    const x = 8 + (index / Math.max(1, days.length - 1)) * 84;
    const y = 18 + (1 - (day.close - min) / span) * 52;
    return { x, y, ...day };
  });
  const line = coords.map((point) => `${point.x},${point.y}`).join(" ");
  return (
    <svg viewBox="0 0 100 88" className="mt-2 h-52 w-full">
      <polyline points={line} fill="none" stroke="#148f4a" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
      {coords.map((point) => (
        <g key={point.label}>
          <circle cx={point.x} cy={point.y} r="1.1" fill="#0e4a32" />
          <text x={point.x} y="84" textAnchor="middle" fontSize="3.2" fill="#5c6e76">
            {point.label}
          </text>
        </g>
      ))}
    </svg>
  );
}

function Bar({ h, color, label }: { h: number; color: string; label: string }) {
  return (
    <div className="flex h-36 w-6 flex-col items-center justify-end">
      <span className="font-mono text-xs text-muted">{label}</span>
      <span className="mt-1 w-full rounded-t" style={{ height: Math.max(4, h * 1.2), background: color }} />
    </div>
  );
}

function Mini({ title, value, note, tone }: { title: string; value: string; note: string; tone: "up" | "down" | "flat" }) {
  const line = tone === "up" ? "border-t-[#148f4a]" : tone === "down" ? "border-t-[#d23b4a]" : "border-t-[#e7c56a]";
  const ink = tone === "up" ? "text-up" : tone === "down" ? "text-down" : "text-fg";
  return (
    <div className={`rounded-2xl border border-[#d5e0e3] border-t-4 bg-white px-3 py-3 ${line}`}>
      <p className="text-xs font-semibold tracking-wide text-muted">{title}</p>
      <p className={`mt-1 font-mono text-lg font-semibold ${ink}`}>{value}</p>
      <p className="text-xs text-muted">{note}</p>
    </div>
  );
}

function Gauge({ score }: { score: number }) {
  return (
    <div className="py-2 text-center">
      <svg viewBox="0 0 200 120" className="mx-auto h-32 w-56">
        <path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke="url(#greed)" strokeWidth="14" strokeLinecap="round" />
        <defs>
          <linearGradient id="greed" x1="0" x2="1">
            <stop offset="0%" stopColor="#d23b4a" />
            <stop offset="50%" stopColor="#e7c56a" />
            <stop offset="100%" stopColor="#148f4a" />
          </linearGradient>
        </defs>
        <line x1="100" y1="100" x2="100" y2="42" stroke="#10242c" strokeWidth="3" strokeLinecap="round" transform={`rotate(${-90 + (score / 100) * 180} 100 100)`} />
        <circle cx="100" cy="100" r="5" fill="#10242c" />
      </svg>
      <p className="font-mono text-3xl font-semibold">{score.toFixed(1)}</p>
      <p className="text-sm font-semibold tracking-wide">{greedLabel(score).toUpperCase()}</p>
    </div>
  );
}

function MoverSide({ title, rows, up }: { title: string; rows: { symbol: string; pct: number }[]; up: boolean }) {
  const max = Math.max(...rows.map((row) => Math.abs(row.pct)), 1);
  return (
    <div>
      <h4 className={`text-xs font-semibold tracking-wide ${up ? "text-up" : "text-down"}`}>{title}</h4>
      <ul className="mt-2 grid gap-2">
        {rows.length === 0 ? <li className="text-sm text-muted">Waiting for saved history.</li> : null}
        {rows.map((row) => (
          <li key={row.symbol} className="grid grid-cols-[4.5rem_1fr_4.5rem] items-center gap-2">
            <span className="text-sm font-semibold">{row.symbol}</span>
            <span className="h-2 overflow-hidden rounded-full bg-surface-2">
              <span className={`block h-full rounded-full ${up ? "bg-up" : "bg-down"}`} style={{ width: `${(Math.abs(row.pct) / max) * 100}%` }} />
            </span>
            <span className={`text-right font-mono text-xs ${up ? "text-up" : "text-down"}`}>
              {row.pct > 0 ? "+" : ""}
              {formatR(row.pct)}%
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
