import { useMemo, useState } from "react";
import type { Bar } from "@/lib/bars";
import { formatPx, formatR } from "@/lib/format";
import { rankNextDayCaps } from "@/lib/intraday";
import { rankTopLong, rankTopShort, type TopPick } from "@/lib/top5";

type Row = { symbol: string; name: string; sector: string; close: number; bias: string; score: number };
type Item = { symbol: string; bars: Bar[] };
type Live = { symbol: string; price: number; previous: number; change: number; changePct: number };

export function TopTenPanel({
  rows,
  items,
  live,
  scanning,
  onOpen,
}: {
  rows: Row[];
  items: Item[];
  live: Live[];
  scanning: boolean;
  onOpen: (symbol: string) => void;
}) {
  const longs = useMemo(() => rankTopLong(rows, items, live), [rows, items, live]);
  const shorts = useMemo(() => rankTopShort(rows, items, live), [rows, items, live]);
  const nextDay = useMemo(() => rankNextDayCaps(rows, items), [rows, items]);
  const liveBy = useMemo(() => new Map(live.map((quote) => [quote.symbol, quote])), [live]);
  const [side, setSide] = useState<"long" | "short" | "cap">("long");
  const bothEmpty = longs.length === 0 && shorts.length === 0;
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-bg px-3 py-3 sm:px-4">
      <div className="top-switch" role="tablist" aria-label="Top 10">
        {(
          [
            ["long", "Long"],
            ["short", "Short"],
            ["cap", "Cap"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={side === id} className={side === id ? "is-on" : ""} onClick={() => setSide(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="top-layout grid items-stretch gap-3 lg:grid-cols-[3fr_1fr]">
        <div className="top-main min-w-0">
          {bothEmpty ? (
            <p className="top-both-empty px-1 py-6 text-sm text-muted">
              {scanning ? "Scanning. Top 10 appears as soon as names agree." : rows.length === 0 ? "No saved scan yet. It runs once after 17:00." : "No name cleared the scanner and swing desk together."}
            </p>
          ) : null}
          <div className={`top-pane${side === "long" ? " is-on" : ""}${bothEmpty ? " is-empty" : ""}`}>
            <PickList title="Long" hint="Next-session longs from the 17:00 scan. A name that already used its circuit, or closed weak, stays off. Live price updates; the order does not." picks={longs} onOpen={onOpen} empty="No long is set up for the next session." />
          </div>
          <div className={`top-pane${side === "short" ? " is-on" : ""}${bothEmpty ? " is-empty" : ""}`}>
            <PickList title="Short" hint="Next-session shorts from the 17:00 scan. Same rules, the other way. Live price updates; the order does not." picks={shorts} onOpen={onOpen} empty="No short is set up for the next session." />
          </div>
        </div>
        <aside className={`top-pane top-cap flex min-w-0 flex-col self-start rounded-2xl border border-line bg-surface p-3${side === "cap" ? " is-on" : ""}`}>
          <h2 className="text-sm font-semibold">Next day cap</h2>
          <p className="mb-3 text-xs leading-4 text-muted">After 17:00. Closed near the high, with room for the next upper cap. Five names at most.</p>
          {nextDay.length === 0 ? (
            <p className="text-xs text-muted">{rows.length === 0 ? "No saved scan yet." : "No next-day cap name."}</p>
          ) : (
            <ul className="grid flex-1 content-start gap-2">
              {nextDay.map((pick) => {
                const quote = liveBy.get(pick.symbol);
                const change = quote ? quote.change : null;
                const up = (quote?.changePct ?? 0) > 0;
                const down = (quote?.changePct ?? 0) < 0;
                const tone = up ? "text-up" : down ? "text-down" : "text-muted";
                return (
                  <li key={pick.symbol}>
                    <button type="button" className={`px-wash flex w-full flex-col items-stretch gap-1 rounded-lg px-2.5 py-2 text-left ${up ? "is-up" : down ? "is-down" : ""}`} onClick={() => onOpen(pick.symbol)}>
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold underline decoration-[#0f6e78] underline-offset-2">{pick.symbol}</span>
                        <span className="text-right font-mono text-xs">
                          <span className="block">{quote ? formatPx(quote.price) : "—"}</span>
                          <span className={`block ${tone}`}>
                            {change == null ? "—" : `${change > 0 ? "+" : ""}${formatR(change)} · ${quote && quote.changePct > 0 ? "+" : ""}${formatR(quote?.changePct ?? 0)}%`}
                          </span>
                        </span>
                      </span>
                      <span className="text-xs font-normal leading-4 text-muted">{pick.why}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}

function PickList({ title, hint, picks, onOpen, empty }: { title: string; hint: string; picks: TopPick[]; onOpen: (symbol: string) => void; empty: string }) {
  return (
    <section className="mb-6">
      <h2 className={`text-sm font-semibold ${title === "Short" ? "text-down" : "text-up"}`}>{title}</h2>
      <p className="mb-3 text-xs text-muted">{hint}</p>
      {picks.length === 0 ? <p className="text-sm text-muted">{empty}</p> : null}
      <ol className="grid gap-3">
        {picks.map((pick, index) => (
          <li key={pick.symbol}>
            <PickCard pick={pick} rank={index + 1} onOpen={onOpen} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function PickCard({ pick, rank, onOpen }: { pick: TopPick; rank: number; onOpen: (symbol: string) => void }) {
  const tone = pick.rsiStatus === "Long" ? "text-up" : "text-muted";
  const facts: [string, string][] = [
    ["EMA 20", fmt(pick.ema20)],
    ["EMA 62", fmt(pick.ema62)],
    ["RSI 14", fmt(pick.rsi)],
    ["Stoch RSI", pair(pick.stochRsiK, pick.stochRsiD)],
    ["Stochastic", pair(pick.stochK, pick.stochD)],
    ["MACD", fmt(pick.macd)],
  ];
  return (
    <article className={`px-wash rounded-2xl border border-line p-3 shadow-sm ${pick.liveChangePct != null && pick.liveChangePct > 0 ? "is-up" : pick.liveChangePct != null && pick.liveChangePct < 0 ? "is-down" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold tracking-wide text-accent">#{rank}</p>
          <p className={`text-xs font-semibold ${pick.side === "SHORT" ? "text-down" : "text-up"}`}>{pick.side}</p>
          <div className="flex flex-wrap items-baseline gap-3">
            <button type="button" className="text-xl font-semibold underline decoration-[#0f6e78] underline-offset-4" onClick={() => onOpen(pick.symbol)}>
              {pick.symbol}
            </button>
            <span className="font-mono text-xl">{formatPx(pick.livePrice ?? pick.close)}</span>
            {pick.liveChangePct != null ? (
              <span className={`font-mono text-sm ${pick.liveChangePct > 0 ? "text-up" : pick.liveChangePct < 0 ? "text-down" : "text-muted"}`}>
                {pick.liveChangePct > 0 ? "+" : ""}
                {formatR(pick.liveChangePct)}%
              </span>
            ) : null}
          </div>
          <p className="text-sm text-muted">
            {pick.name}
            {pick.sector ? ` · ${pick.sector}` : ""}
          </p>
        </div>
        <div className="text-right">
          <p className={`text-sm font-semibold ${tone}`}>{pick.rsiStatus}</p>
          <p className="text-xs text-muted">{pick.livePrice == null ? "Last close" : "Live"}</p>
          <p className="text-xs text-muted">{pick.votes === 3 ? "3 sources" : "2 sources"}</p>
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {facts.map(([label, value]) => (
          <div key={label} className="rounded-lg bg-bg px-2 py-2">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="font-mono text-sm">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-sm leading-6 text-muted">{pick.blend}</p>
      <p className="mt-2 text-xs text-muted">
        Scanner {pick.scanScore} · Desk {pick.deskScore}
        {pick.liveChangePct == null ? "" : ` · Live ${pick.liveChangePct > 0 ? "+" : ""}${formatR(pick.liveChangePct)}%`}
      </p>
    </article>
  );
}

function fmt(value: number | null) {
  return value == null ? "—" : formatR(value);
}

function pair(a: number | null, b: number | null) {
  return `${fmt(a)} / ${fmt(b)}`;
}
