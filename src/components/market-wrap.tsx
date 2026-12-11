import { useEffect, useMemo, useState } from "react";
import { formatInt, formatPx, formatR } from "@/lib/format";
import { getPointBoard, type IndexQuote, type LiveQuote, type PointRow } from "@/lib/psx.functions";

const SECTOR_COLORS = ["#7c5cbf", "#8aa0aa", "#1aa6a6", "#3d7ea6", "#e0b15a"];

function compact(n: number) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} K`;
  return formatInt(Math.round(n));
}

function karachiEvening(now = new Date()) {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", hourCycle: "h23" }).format(now),
  );
  const date = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Karachi",
    weekday: "long",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(now);
  return { final: hour >= 17, date };
}

function tileColor(pct: number) {
  if (pct >= 4) return "#0e7a45";
  if (pct >= 1) return "#1ea36a";
  if (pct > 0.05) return "#8fd9a8";
  if (pct < -4) return "#c43142";
  if (pct <= -1) return "#e07a86";
  if (pct < -0.05) return "#f3c1c6";
  return "#d5e0e3";
}

type Tile = { symbol: string; pct: number; volume: number; x: number; y: number; w: number; h: number };

function splitTiles(rows: { symbol: string; pct: number; volume: number }[], x: number, y: number, w: number, h: number, out: Tile[]) {
  if (rows.length === 0 || w < 1 || h < 1) return;
  if (rows.length === 1) {
    out.push({ ...rows[0], x, y, w, h });
    return;
  }
  const total = rows.reduce((sum, row) => sum + row.volume, 0) || 1;
  let acc = 0;
  let cut = 1;
  for (let i = 0; i < rows.length - 1; i += 1) {
    acc += rows[i].volume;
    cut = i + 1;
    if (acc >= total / 2) break;
  }
  const left = rows.slice(0, cut);
  const right = rows.slice(cut);
  const share = left.reduce((sum, row) => sum + row.volume, 0) / total;
  if (w >= h) {
    const lw = w * share;
    splitTiles(left, x, y, lw, h, out);
    splitTiles(right, x + lw, y, w - lw, h, out);
  } else {
    const lh = h * share;
    splitTiles(left, x, y, w, lh, out);
    splitTiles(right, x, y + lh, w, h - lh, out);
  }
}

export function MarketWrap({ live, tape, busy }: { live: LiveQuote[]; tape: IndexQuote[]; busy: boolean }) {
  const [points, setPoints] = useState<PointRow[]>([]);
  const stamp = karachiEvening();
  const kse = tape.find((item) => item.label === "KSE-100") ?? null;
  const kse30 = tape.find((item) => item.label === "KSE-30") ?? null;
  const kmi = tape.find((item) => item.label === "KMI-30") ?? null;

  useEffect(() => {
    let stop = false;
    const pull = () => {
      void getPointBoard()
        .then((next) => {
          if (!stop) setPoints(next.items);
        })
        .catch(() => undefined);
    };
    pull();
    const id = window.setInterval(pull, 60_000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, []);

  const stats = useMemo(() => {
    const up = live.filter((item) => item.change > 0).length;
    const down = live.filter((item) => item.change < 0).length;
    const flat = live.filter((item) => item.change === 0).length;
    const volume = live.reduce((sum, item) => sum + item.volume, 0);
    const value = live.reduce((sum, item) => sum + item.volume * item.price, 0);
    const sectors = new Map<string, number>();
    for (const item of live) {
      const key = item.sector || "Other";
      sectors.set(key, (sectors.get(key) ?? 0) + item.volume * item.price);
    }
    const ranked = [...sectors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const sectorTotal = ranked.reduce((sum, row) => sum + row[1], 0) || 1;
    const tiles = [...live].sort((a, b) => b.volume - a.volume).slice(0, 36).map((item) => ({
      symbol: item.symbol,
      pct: item.changePct,
      volume: item.volume,
    }));
    const laid: Tile[] = [];
    splitTiles(tiles, 0, 0, 1000, 280, laid);
    const majors = [...live].sort((a, b) => b.volume - a.volume).slice(0, 10);
    const bySymbol = new Map(live.map((item) => [item.symbol, item]));
    return { up, down, flat, volume, value, ranked, sectorTotal, laid, majors, bySymbol };
  }, [live]);

  const added = points.filter((row) => row.points > 0).sort((a, b) => b.points - a.points).slice(0, 6);
  const dragged = points.filter((row) => row.points < 0).sort((a, b) => a.points - b.points).slice(0, 6);
  const breadth = stats.up + stats.down + stats.flat || 1;
  const span = kse && kse.high != null && kse.low != null ? kse.high - kse.low : 0;
  const range = kse && span > 0 && kse.low != null ? Math.min(100, Math.max(0, ((kse.value - kse.low) / span) * 100)) : 50;
  let dash = 0;
  const ring = 2 * Math.PI * 58;

  if (live.length === 0) {
    return <p className="px-4 py-10 text-sm text-muted">{busy ? "Loading the session." : "No session prices yet."}</p>;
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto bg-bg px-3 py-3 text-fg sm:px-4">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-xs font-semibold tracking-[0.14em] text-up">DAILY CLOSING REPORT · REGULAR SESSION</p>
          <h2 className="text-2xl font-semibold">
            Market wrap <span className="text-up">Daily digest</span>
          </h2>
        </div>
        <div className="text-right">
          <p className="rounded-full border border-[#d5e0e3] bg-white px-3 py-1 text-sm">{stamp.date}</p>
          <p className="mt-1 text-xs text-muted">{stamp.final ? "Evening close" : "Running session · final wrap after 17:00"}</p>
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-[1.6fr_0.8fr]">
        <section className="rounded-2xl border border-[#b7ddd2] bg-white p-4">
          <p className="text-xs font-semibold tracking-wide text-muted">BENCHMARK KSE-100</p>
          <p className="mt-1 font-mono text-4xl font-semibold">
            {kse ? formatPx(kse.value) : "—"} <span className="text-base font-normal text-muted">pts</span>
          </p>
          {kse ? (
            <p className={`mt-2 inline-flex rounded-full px-3 py-1 font-mono text-sm ${kse.change >= 0 ? "tint-up text-up" : "tint-down text-down"}`}>
              {kse.change >= 0 ? "▲" : "▼"} {formatR(Math.abs(kse.change))} ({kse.changePct >= 0 ? "+" : ""}
              {formatR(kse.changePct)}%)
            </p>
          ) : null}
          <div className="mt-4 flex items-center gap-3 text-xs text-muted">
            <span>Day low {kse?.low != null ? formatInt(Math.round(kse.low)) : "—"}</span>
            <span className="relative h-2 flex-1 rounded-full bg-surface-2">
              <span className="absolute top-0 h-2 rounded-full bg-up" style={{ width: `${range}%` }} />
            </span>
            <span>Day high {kse?.high != null ? formatInt(Math.round(kse.high)) : "—"}</span>
          </div>
        </section>
        <div className="grid grid-cols-2 gap-3">
          <StatCard label="Total volume" value={compact(stats.volume)} note="shares" />
          <StatCard label="Traded value" value={`PKR ${compact(stats.value)}`} note="session" />
          <StatCard label="KSE-30" value={kse30 ? formatPx(kse30.value) : "—"} note={kse30 ? `${kse30.changePct >= 0 ? "+" : ""}${formatR(kse30.changePct)}%` : ""} />
          <StatCard label="KMI-30" value={kmi ? formatPx(kmi.value) : "—"} note={kmi ? `${kmi.changePct >= 0 ? "+" : ""}${formatR(kmi.changePct)}%` : ""} />
        </div>
      </div>

      <div className="mt-3 rounded-2xl border border-[#d5e0e3] bg-white px-4 py-3">
        <div className="mb-2 flex justify-between text-sm">
          <span className="text-up">Advancers {stats.up}</span>
          <span className="text-muted">Unchanged {stats.flat}</span>
          <span className="text-down">Decliners {stats.down}</span>
        </div>
        <div className="flex h-3 overflow-hidden rounded-full">
          <span className="bg-up" style={{ width: `${(stats.up / breadth) * 100}%` }} />
          <span className="bg-[#c5d0d4]" style={{ width: `${(stats.flat / breadth) * 100}%` }} />
          <span className="bg-down" style={{ width: `${(stats.down / breadth) * 100}%` }} />
        </div>
      </div>

      <section className="mt-3">
        <h3 className="mb-2 text-sm font-semibold">Volume heatmap</h3>
        <div className="relative h-64 overflow-hidden rounded-2xl border border-[#d5e0e3] bg-white">
          {stats.laid.map((tile) => (
            <div
              key={tile.symbol}
              className="absolute overflow-hidden border border-white/70 px-1 py-1 text-white"
              style={{
                left: `${tile.x / 10}%`,
                top: `${(tile.y / 280) * 100}%`,
                width: `${tile.w / 10}%`,
                height: `${(tile.h / 280) * 100}%`,
                background: tileColor(tile.pct),
                color: Math.abs(tile.pct) < 1 ? "#10242c" : "#fff",
              }}
            >
              {tile.w > 70 && tile.h > 36 ? <p className="truncate text-xs font-semibold">{tile.symbol}</p> : null}
              {tile.w > 90 && tile.h > 52 ? (
                <p className="font-mono text-xs">
                  {tile.pct > 0 ? "+" : ""}
                  {formatR(tile.pct)}%
                </p>
              ) : null}
            </div>
          ))}
        </div>
      </section>

      <section className="mt-3 rounded-2xl border border-[#d5e0e3] bg-white p-4">
        <h3 className="mb-3 text-sm font-semibold">Sector turnover · top 5</h3>
        <div className="grid items-center gap-4 sm:grid-cols-[180px_1fr]">
          <svg viewBox="0 0 160 160" className="mx-auto h-40 w-40">
            <circle cx="80" cy="80" r="58" fill="none" stroke="#e6eef0" strokeWidth="18" />
            {stats.ranked.map(([name, value], index) => {
              const share = value / stats.sectorTotal;
              const length = share * ring;
              const node = (
                <circle
                  key={name}
                  cx="80"
                  cy="80"
                  r="58"
                  fill="none"
                  stroke={SECTOR_COLORS[index]}
                  strokeWidth="18"
                  strokeDasharray={`${length} ${ring - length}`}
                  strokeDashoffset={-dash}
                  transform="rotate(-90 80 80)"
                />
              );
              dash += length;
              return node;
            })}
            <text x="80" y="78" textAnchor="middle" fontSize="11" fill="#5c6e76">
              Turnover
            </text>
            <text x="80" y="96" textAnchor="middle" fontSize="13" fontWeight="700" fill="#10242c">
              {compact(stats.value)}
            </text>
          </svg>
          <ul className="grid gap-2">
            {stats.ranked.map(([name, value], index) => (
              <li key={name} className="flex items-center gap-2 text-sm">
                <span className="size-2.5 rounded-full" style={{ background: SECTOR_COLORS[index] }} />
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <span className="font-mono text-xs">{compact(value)}</span>
                <span className="w-10 text-right font-mono text-xs">{Math.round((value / stats.sectorTotal) * 100)}%</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <MoverList title="Index movers · added" rows={added} live={stats.bySymbol} up />
        <MoverList title="Index movers · dragged" rows={dragged} live={stats.bySymbol} up={false} />
      </div>

      <section className="mt-3">
        <h3 className="mb-2 text-sm font-semibold">Major shares · today's prints</h3>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {stats.majors.map((item) => (
            <div key={item.symbol} className="rounded-xl border border-[#d5e0e3] bg-white px-3 py-2">
              <p className="text-xs font-semibold">{item.symbol}</p>
              <p className="font-mono text-sm">{formatPx(item.price)}</p>
              <p className={`font-mono text-xs ${item.changePct >= 0 ? "text-up" : "text-down"}`}>
                {item.changePct > 0 ? "+" : ""}
                {formatR(item.changePct)}%
              </p>
            </div>
          ))}
        </div>
      </section>
      <p className="mt-3 text-xs text-muted">Built from the PSX session tape. Not investment advice.</p>
    </div>
  );
}

function StatCard({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-2xl border border-[#d5e0e3] bg-white px-3 py-3">
      <p className="text-xs font-semibold tracking-wide text-muted">{label}</p>
      <p className="mt-1 font-mono text-lg font-semibold">{value}</p>
      <p className="text-xs text-muted">{note}</p>
    </div>
  );
}

function MoverList({ title, rows, live, up }: { title: string; rows: PointRow[]; live: Map<string, LiveQuote>; up: boolean }) {
  return (
    <section className="rounded-2xl border border-[#d5e0e3] bg-white p-3">
      <h3 className={`text-sm font-semibold ${up ? "text-up" : "text-down"}`}>{title}</h3>
      <ul className="mt-2 grid gap-1">
        {rows.length === 0 ? <li className="text-sm text-muted">Waiting for index points.</li> : null}
        {rows.map((row) => {
          const quote = live.get(row.symbol);
          return (
            <li key={row.symbol} className="flex items-center justify-between gap-2 text-sm">
              <span className="min-w-0">
                <span className="font-semibold">{row.symbol}</span>
                <span className="ml-2 text-xs text-muted">{row.sector}</span>
              </span>
              <span className="text-right font-mono text-xs">
                <span className={up ? "text-up" : "text-down"}>
                  {row.points > 0 ? "+" : ""}
                  {formatR(row.points)}
                </span>
                {quote ? <span className="ml-2 text-muted">{quote.changePct > 0 ? "+" : ""}{formatR(quote.changePct)}%</span> : null}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
