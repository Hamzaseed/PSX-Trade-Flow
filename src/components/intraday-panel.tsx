import { useEffect, useMemo, useState } from "react";
import { DeskPanel } from "@/components/desk-panel";
import { Intraday15 } from "@/components/intraday-15";
import type { Bar } from "@/lib/bars";
import { circuitFor, circuitPctLabel } from "@/lib/circuit";
import { formatInt, formatPx, formatR } from "@/lib/format";
import { rankIntradayUpside } from "@/lib/intraday";
import { getBookQuotes, type BookQuote, type LiveQuote } from "@/lib/psx.functions";
import { karachiStamp } from "@/lib/time";

type Row = { symbol: string; name: string; sector: string; close: number; bias: string; score: number };
type Item = { symbol: string; bars: Bar[] };
type Live = { symbol: string; price: number; previous: number; high: number | null; changePct: number; volume: number };

export function IntradayPanel({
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
  const picks = useMemo(() => rankIntradayUpside(rows, items, live), [rows, items, live]);
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-bg px-3 py-3 sm:px-4">
      <h2 className="text-sm font-semibold">Intraday</h2>
      <p className="mb-3 text-xs text-muted">Today's upside only. Taken from the 17:00 scan, then kept if the live price still has room under the {circuitPctLabel(karachiStamp().ymd)} circuit. Sorted by how many long signals agree.</p>
      {picks.length === 0 ? (
        <p className="text-sm text-muted">
          {scanning ? "Scanning. Intraday names appear when a long setup still has room today." : rows.length === 0 ? "No saved scan yet. It runs once after 17:00." : "No name still has room for an upside trade today."}
        </p>
      ) : (
        <ol className="grid gap-2">
          {picks.map((pick, index) => (
            <li key={pick.symbol}>
              <button type="button" className="flex w-full items-center gap-3 rounded-2xl border border-line bg-surface px-3 py-3 text-left hover:bg-surface-2" onClick={() => onOpen(pick.symbol)}>
                <span className="w-8 font-mono text-sm text-muted">#{index + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-lg font-semibold underline decoration-[#0f6e78] underline-offset-4">{pick.symbol}</span>
                  <span className="block truncate text-xs text-muted">
                    {pick.name}
                    {pick.sector ? ` · ${pick.sector}` : ""}
                  </span>
                </span>
                <span className="text-right font-mono text-sm">
                  <span className="block">{formatPx(pick.price)}</span>
                  <span className="block text-xs text-muted">Vol {formatInt(pick.volume)}</span>
                </span>
                <span className="w-24 text-right font-mono text-sm text-up">
                  <span className="block">{pick.changePct > 0 ? "+" : ""}{formatR(pick.changePct)}%</span>
                  <span className="block text-xs text-muted">Room {formatR(pick.roomPct)}%</span>
                </span>
                <span className="hidden w-24 text-right text-xs text-muted sm:block">
                  Scan {pick.score}
                  <span className="block">Desk {pick.deskScore}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function IntradayDesk({
  symbol,
  quote,
  barsFor,
  ensureBars,
  benchmark,
  onClose,
  onRsi,
  onZone,
  onElder,
  onAbcd,
  onDesk,
  onPrice,
  start = "setup",
}: {
  symbol: string;
  quote: LiveQuote | null;
  barsFor: (symbol: string) => Bar[] | null;
  ensureBars: (symbol: string) => Promise<Bar[]>;
  benchmark: string;
  onClose: () => void;
  onRsi: () => void;
  onZone: () => void;
  onElder: () => void;
  onAbcd: () => void;
  onDesk: () => void;
  onPrice: () => void;
  start?: "setup" | "m15";
}) {
  const [bars, setBars] = useState<Bar[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pane, setPane] = useState<"setup" | "m15">(start);
  const books = useBooks(symbol);

  useEffect(() => {
    let stop = false;
    const cached = barsFor(symbol);
    if (cached) {
      setBars(cached);
      setLoading(false);
      setError(null);
      return;
    }
    setBars(null);
    setLoading(true);
    setError(null);
    void ensureBars(symbol)
      .then((next) => {
        if (stop) return;
        setBars(next);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (stop) return;
        setError(err instanceof Error ? err.message : "Daily history did not load.");
        setLoading(false);
      });
    return () => {
      stop = true;
    };
  }, [symbol]);

  useEffect(() => {
    setPane(start);
  }, [symbol, start]);

  const plan = quote && quote.previous > 0 ? intradayPlan(quote) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <div className="flex items-center justify-end gap-4 border-b border-line px-4 py-2">
        <button type="button" className="btn-ghost relative z-10 rounded-md px-3 py-1.5 text-sm" onMouseDown={(event) => event.stopPropagation()} onClick={onDesk}>
          Swing desk
        </button>
        <button type="button" className="btn-ghost relative z-10 rounded-md px-3 py-1.5 text-sm" onMouseDown={(event) => event.stopPropagation()} onClick={onRsi}>
          RSI chart
        </button>
        <button type="button" className="btn-ghost relative z-10 rounded-md px-3 py-1.5 text-sm" onMouseDown={(event) => event.stopPropagation()} onClick={onPrice}>
          Price
        </button>
        <button type="button" className="btn-ghost relative z-10 rounded-md px-3 py-1.5 text-sm" onMouseDown={(event) => event.stopPropagation()} onClick={onZone}>
          Demand zone
        </button>
        <button type="button" className="btn-ghost relative z-10 rounded-md px-3 py-1.5 text-sm" onMouseDown={(event) => event.stopPropagation()} onClick={onElder}>
          Elder
        </button>
        <button type="button" className="btn-ghost relative z-10 rounded-md px-3 py-1.5 text-sm" onMouseDown={(event) => event.stopPropagation()} onClick={onAbcd}>
          ABCD
        </button>
        <button type="button" className="text-sm text-muted underline underline-offset-2" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="flex gap-2 px-4 pt-3" role="tablist" aria-label="Intraday setup">
        <button type="button" role="tab" aria-selected={pane === "setup"} className={`rounded-md px-3 py-1.5 text-sm ${pane === "setup" ? "btn-primary" : "btn-secondary"}`} onClick={() => setPane("setup")}>
          Setup
        </button>
        <button type="button" role="tab" aria-selected={pane === "m15"} className={`rounded-md px-3 py-1.5 text-sm ${pane === "m15" ? "btn-primary" : "btn-secondary"}`} onClick={() => setPane("m15")}>
          15 min
        </button>
      </div>
      {pane === "m15" ? (
        <Intraday15 symbol={symbol} livePrice={quote && quote.price > 0 ? quote.price : null} />
      ) : (
      <>
      {plan ? (
        <section className="mx-auto grid w-full max-w-6xl gap-2 px-3 pt-3 sm:px-4">
          <div className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
            <p className="text-xs font-semibold tracking-[0.14em] text-accent">INTRADAY · UPSIDE</p>
            <p className="mt-1 text-sm text-muted">
              Live price is the entry. Stop is today's low. Targets stay inside the {circuitPctLabel(karachiStamp().ymd)} PSX circuit
              {plan.roomPct <= 0 ? ". Price is already at the ordinary cap, so there is no fresh long left today." : `. ${formatR(plan.roomPct)}% of room is left.`}
            </p>
            <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Level label="Entry" value={formatPx(plan.entry)} />
              <Level label="Stop" value={plan.stop == null ? "—" : formatPx(plan.stop)} />
              <Level label="TP1" value={plan.tp1 == null ? "—" : formatPx(plan.tp1)} />
              <Level label="Cap" value={formatPx(plan.cap)} />
            </dl>
            <BookLine quote={books[symbol]} />
          </div>
        </section>
      ) : null}
      {quote ? (
        <DeskPanel item={quote} bars={bars} loading={loading} error={error} benchmark={benchmark} variant="live" />
      ) : (
        <p className="px-4 py-6 text-sm text-muted">{symbol} is not on the live board yet.</p>
      )}
      </>
      )}
    </div>
  );
}

function useBooks(key: string) {
  const [books, setBooks] = useState<Record<string, BookQuote>>({});
  useEffect(() => {
    const symbols = key.split(",").map((symbol) => symbol.trim()).filter(Boolean);
    if (symbols.length === 0) return;
    let stop = false;
    const load = () => {
      void getBookQuotes({ data: { symbols } })
        .then((result) => {
          if (stop) return;
          const next: Record<string, BookQuote> = {};
          for (const quote of result.quotes) next[quote.symbol] = quote;
          setBooks(next);
        })
        .catch(() => {
          if (stop) return;
          const next: Record<string, BookQuote> = {};
          for (const symbol of symbols) next[symbol] = { symbol, bid: null, bidQty: null, ask: null, askQty: null, weekHigh: null, weekLow: null, freeFloat: null, shares: null, spread: null, last: null, dayLow: null, dayHigh: null, lowerLock: null, upperLock: null };
          setBooks(next);
        });
    };
    load();
    const timer = window.setInterval(load, 45_000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [key]);
  return books;
}

function BookLine({ quote }: { quote: BookQuote | undefined }) {
  if (!quote) return <span className="mt-1 block text-xs text-muted">Reading bid / ask</span>;
  if (quote.bid == null && quote.ask == null) {
    return <span className="mt-1 block text-xs text-muted">Bid / ask not on the tape</span>;
  }
  return (
    <span className="mt-1 block font-mono text-xs leading-4">
      <span className="text-up">Bid {quote.bid == null ? "—" : formatPx(quote.bid)}{quote.bidQty == null ? "" : ` · ${formatInt(quote.bidQty)}`}</span>
      <span className="text-muted"> · </span>
      <span className="text-down">Ask {quote.ask == null ? "—" : formatPx(quote.ask)}{quote.askQty == null ? "" : ` · ${formatInt(quote.askQty)}`}</span>
    </span>
  );
}

function intradayPlan(quote: LiveQuote) {
  const cap = quote.previous + circuitFor(karachiStamp().ymd, quote.previous);
  const entry = quote.price;
  const stop = quote.low != null && quote.low < entry ? quote.low : quote.previous < entry ? quote.previous : null;
  const room = cap - entry;
  const roomPct = entry > 0 ? (room / entry) * 100 : 0;
  const risk = stop == null ? null : entry - stop;
  const oneR = risk != null && risk > 0 ? entry + risk : null;
  const tp1 = room <= 0 ? null : oneR == null ? round2(Math.min(entry + room * 0.5, cap)) : round2(Math.min(oneR, cap));
  return { entry, stop, tp1: tp1 != null && tp1 > entry ? tp1 : null, cap: round2(cap), roomPct };
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function Level({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-line bg-bg px-3 py-2">
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-1 font-mono text-sm font-semibold">{value}</dd>
    </div>
  );
}
