import { useEffect, useMemo, useState } from "react";
import { DeskPanel } from "@/components/desk-panel";
import type { Bar } from "@/lib/bars";
import { buildDeskView } from "@/lib/desk-view";
import { formatInt, formatPx, formatR } from "@/lib/format";
import type { IndexQuote, LiveQuote } from "@/lib/psx.functions";

type Cached = { symbol: string; name: string; sector: string; bars: Bar[] };

function entryOf(view: { entryLow: number | null; entryHigh: number | null; stop: number | null } | null) {
  if (!view || view.entryLow == null || view.stop == null) return "—";
  return `${formatPx(view.entryLow)} – ${formatPx(view.entryHigh)}`;
}

export function SwingDeskPanel({
  live,
  kse,
  cached,
  ensureBars,
  focus,
  homeKey,
  onSymbol,
  onCloseFocus,
  onRsi,
  onZone,
  onElder,
  onAbcd,
  onPrice,
}: {
  live: LiveQuote[];
  kse: IndexQuote | null;
  cached: Cached[];
  ensureBars: (symbol: string) => Promise<Bar[]>;
  focus: string | null;
  homeKey: number;
  onSymbol: (symbol: string | null) => void;
  onCloseFocus: () => void;
  onRsi: (symbol: string) => void;
  onZone: (symbol: string) => void;
  onElder: (symbol: string) => void;
  onAbcd: (symbol: string) => void;
  onPrice: (symbol: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [bars, setBars] = useState<Bar[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bySymbol = useMemo(() => {
    const map = new Map<string, Cached>();
    for (const item of cached) map.set(item.symbol, item);
    return map;
  }, [cached]);

  const rows = useMemo(() => {
    return live
      .map((quote) => {
        const history = bySymbol.get(quote.symbol);
        const view = history && history.bars.length > 30 ? buildDeskView(history.bars, quote.price) : null;
        return { quote, view };
      })
      .sort((a, b) => (b.view?.score ?? -1) - (a.view?.score ?? -1) || Math.abs(b.quote.changePct) - Math.abs(a.quote.changePct));
  }, [live, bySymbol]);

  const typed = query.trim().toUpperCase();
  const matches = typed
    ? live
        .filter((item) => item.symbol.startsWith(typed) || item.name.toUpperCase().includes(typed))
        .slice(0, 8)
    : [];

  async function openPlan(symbol: string) {
    const next = symbol.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(next)) return;
    setQuery(next);
    setOpen(false);
    setPicked(next);
    onSymbol(next);
    setError(null);
    const known = bySymbol.get(next);
    if (known && known.bars.length > 30) {
      setBars(known.bars);
      return;
    }
    setBars(null);
    setLoading(true);
    try {
      const nextBars = await ensureBars(next);
      setBars(nextBars);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Daily history did not load.");
    }
    setLoading(false);
  }

  useEffect(() => {
    if (focus) void openPlan(focus);
  }, [focus]);

  useEffect(() => {
    if (!focus) {
      setPicked(null);
      onSymbol(null);
    }
  }, [homeKey]);

  const quote = live.find((item) => item.symbol === picked) ?? null;

  const nextSearch = (
    <form
      className="relative w-36 shrink-0 sm:w-52"
      onSubmit={(event) => {
        event.preventDefault();
        void openPlan(matches[0]?.symbol || typed);
      }}
    >
      <input
        aria-label="Next symbol"
        className="h-9 w-full rounded-lg border border-line bg-bg px-2 font-mono text-sm"
        value={query}
        placeholder="Search"
        onChange={(event) => {
          setQuery(event.target.value.toUpperCase());
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
      />
      {open && matches.length > 0 ? (
        <ul className="absolute left-0 top-full z-20 mt-1 max-h-64 w-full overflow-auto rounded-xl border border-line bg-surface shadow-lg">
          {matches.map((item) => (
            <li key={item.symbol}>
              <button
                type="button"
                className="flex w-full items-baseline gap-2 px-3 py-2 text-left hover:bg-surface-2"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void openPlan(item.symbol)}
              >
                <span className="font-mono">{item.symbol}</span>
                <span className="truncate text-xs text-muted">{item.name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </form>
  );

  if (focus || picked) {
    if (!quote) {
      return (
        <div className="flex min-h-0 flex-1 flex-col bg-bg">
          <div className="flex items-center gap-3 border-b border-line px-4 py-2">
            {nextSearch}
            <button type="button" className="ml-auto text-sm text-muted underline underline-offset-2" onClick={onCloseFocus}>
              Close
            </button>
          </div>
          <p className="px-4 py-8 text-sm text-muted">{loading || focus ? "Opening the report." : "That symbol is not on the live board yet."}</p>
        </div>
      );
    }
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-bg">
        <div className="flex items-center gap-3 border-b border-line px-4 py-2">
          {nextSearch}
          <div className="ml-auto flex items-center gap-4">
          <button type="button" className="btn-ghost relative z-10 rounded-md px-3 py-1.5 text-sm" onMouseDown={(event) => event.stopPropagation()} onClick={() => onRsi(quote.symbol)}>
            RSI chart
          </button>
          <button type="button" className="btn-ghost relative z-10 rounded-md px-3 py-1.5 text-sm" onMouseDown={(event) => event.stopPropagation()} onClick={() => onPrice(quote.symbol)}>
            Price
          </button>
          <button type="button" className="btn-ghost relative z-10 rounded-md px-3 py-1.5 text-sm" onMouseDown={(event) => event.stopPropagation()} onClick={() => onZone(quote.symbol)}>
            Demand zone
          </button>
          <button type="button" className="btn-ghost relative z-10 rounded-md px-3 py-1.5 text-sm" onMouseDown={(event) => event.stopPropagation()} onClick={() => onElder(quote.symbol)}>
            Elder
          </button>
          <button type="button" className="btn-ghost relative z-10 rounded-md px-3 py-1.5 text-sm" onMouseDown={(event) => event.stopPropagation()} onClick={() => onAbcd(quote.symbol)}>
            ABCD
          </button>
          <button
            type="button"
            className="text-sm text-muted underline underline-offset-2"
            onClick={() => {
              setPicked(null);
              onSymbol(null);
              if (focus) onCloseFocus();
            }}
          >
            Close
          </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <DeskPanel item={quote} bars={bars} loading={loading} error={error} benchmark={kse ? "KSE-100" : ""} variant="swing" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-bg">
      <div className="min-h-0 flex-1 overflow-auto px-3 py-3 sm:px-4">
        <form
          className="flex items-center gap-2 rounded-2xl border border-line bg-surface p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void openPlan(matches[0]?.symbol || typed);
          }}
        >
          <div className="relative min-w-0 flex-1">
            <input
              aria-label="Ticker"
              className="h-11 w-full rounded-xl border border-line bg-bg px-3 font-mono text-sm"
              value={query}
              placeholder="Search"
              onChange={(event) => {
                setQuery(event.target.value.toUpperCase());
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
              onBlur={() => window.setTimeout(() => setOpen(false), 150)}
            />
            {open && matches.length > 0 ? (
              <ul className="absolute left-0 top-full z-20 mt-1 max-h-64 w-full overflow-auto rounded-xl border border-line bg-surface shadow-lg">
                {matches.map((item) => (
                  <li key={item.symbol}>
                    <button
                      type="button"
                      className="flex w-full items-baseline gap-2 px-3 py-2 text-left hover:bg-surface-2"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => void openPlan(item.symbol)}
                    >
                      <span className="font-mono">{item.symbol}</span>
                      <span className="truncate text-xs text-muted">{item.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <button type="submit" className="btn-primary h-11 shrink-0 rounded-xl px-4 text-sm">
            Build plan
          </button>
        </form>
        <div className="desk-scroll mt-3 overflow-auto rounded-2xl border border-line bg-surface">
          {rows.length === 0 ? <p className="px-4 py-8 text-sm text-muted">Loading the share list.</p> : null}
          {rows.length > 0 ? (
            <table className="desk-board w-full min-w-[980px] text-sm">
              <thead className="sticky top-0 bg-surface text-left text-xs uppercase tracking-wide text-muted">
                <tr className="border-b border-line">
                  <th className="px-3 py-2 font-medium">Symbol</th>
                  <th className="px-2 py-2 font-medium">Score</th>
                  <th className="px-2 py-2 text-right font-medium">Price</th>
                  <th className="px-2 py-2 text-right font-medium">Change</th>
                  <th className="px-2 py-2 text-right font-medium">Volume</th>
                  <th className="px-2 py-2 text-right font-medium">Entry</th>
                  <th className="px-2 py-2 text-right font-medium">SL</th>
                  <th className="px-2 py-2 text-right font-medium">TP1</th>
                  <th className="px-2 py-2 text-right font-medium">TP2</th>
                  <th className="px-2 py-2 text-right font-medium">TP3</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 80).map(({ quote, view }) => {
                  const positive = quote.change >= 0;
                  const score = view?.score;
                  const scoreTone = score == null ? "score-low" : score >= 60 ? "score-high" : score >= 45 ? "score-mid" : "score-low";
                  const volume = quote.volume > 0 ? quote.volume : (view?.volume ?? 0);
                  return (
                    <tr key={quote.symbol} className="cursor-pointer border-b border-line last:border-0 hover:bg-surface-2" onClick={() => void openPlan(quote.symbol)}>
                      <td className="px-3 py-2">
                        <span className="font-mono">{quote.symbol}</span>
                        <span className="mt-0.5 block max-w-[14rem] truncate text-xs text-muted">{quote.name}</span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2">
                        <span className="inline-flex items-center gap-1">
                          {view ? (
                            <span className={`bias-mark ${view.direction === "LONG" ? "is-long" : view.direction === "SHORT" ? "is-short" : "is-flat"}`} title={view.direction === "NONE" ? "No bias" : `${view.direction} bias`}>
                              {view.direction === "NONE" ? "FLAT" : view.direction}
                            </span>
                          ) : null}
                          <span className={`score-pill ${scoreTone}`} title="Score band, not the price direction.">{view ? view.score : "—"}</span>
                        </span>
                      </td>
                      <td className="px-2 py-2 text-right font-mono">{formatPx(quote.price)}</td>
                      <td className={`px-2 py-2 text-right font-mono ${positive ? "text-up" : "text-down"}`}>
                        {positive ? "+" : ""}
                        {formatR(quote.changePct)}%
                      </td>
                      <td className="px-2 py-2 text-right font-mono">{formatInt(volume)}</td>
                      <td className="whitespace-nowrap px-2 py-2 text-right font-mono text-xs">{entryOf(view)}</td>
                      <td className="px-2 py-2 text-right font-mono">{view?.stop == null ? "—" : formatPx(view.stop)}</td>
                      <td className="px-2 py-2 text-right font-mono">{view?.tp1 == null ? "—" : formatPx(view.tp1)}</td>
                      <td className="px-2 py-2 text-right font-mono">{view?.tp2 == null ? "—" : formatPx(view.tp2)}</td>
                      <td className="px-2 py-2 text-right font-mono">{view == null ? "—" : view.tp3 == null ? "None" : formatPx(view.tp3)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : null}
        </div>
      </div>
    </div>
  );
}
