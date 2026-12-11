import { useEffect, useMemo, useRef, useState } from "react";
import { formatPx, formatR } from "@/lib/format";
import { readSnapshot } from "@/lib/idb";
import { formatVolume, readRsiChart, type RsiRead } from "@/lib/rsi-chart";
import { getEodBatch, getUniverse } from "@/lib/psx.functions";
import { rankRsiNames } from "@/components/setup-panel";
import type { Bar } from "@/lib/bars";

const W = 760;
const PAD_L = 8;
const PAD_R = 52;

function fmt(n: number | null, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("en-PK", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function pathOf(values: (number | null)[], min: number, max: number, top: number, height: number): string {
  const span = max - min || 1;
  const inner = W - PAD_L - PAD_R;
  let d = "";
  values.forEach((value, i) => {
    if (value == null) return;
    const x = PAD_L + (values.length <= 1 ? inner / 2 : (i / (values.length - 1)) * inner);
    const y = top + height - ((value - min) / span) * height;
    d += `${d ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return d;
}

function PricePane({ read, livePrice }: { read: RsiRead; livePrice?: number | null }) {
  const bars = read.bars;
  const highs = bars.map((bar) => bar.high);
  const lows = bars.map((bar) => bar.low);
  const emaHi = read.ema20Line.filter((n): n is number => n != null);
  const emaLo = read.ema62Line.filter((n): n is number => n != null);
  const extra = livePrice != null && livePrice > 0 ? [livePrice] : [];
  const min = Math.min(...lows, ...emaLo, ...extra);
  const max = Math.max(...highs, ...emaHi, ...extra);
  const pad = (max - min) * 0.08 || 1;
  const lo = min - pad;
  const hi = max + pad;
  const top = 12;
  const height = 188;
  const inner = W - PAD_L - PAD_R;
  const slot = inner / bars.length;
  const yOf = (value: number) => top + height - ((value - lo) / (hi - lo || 1)) * height;
  const ticks = [hi, (hi + lo) / 2, lo];
  const last = bars[bars.length - 1]?.close;
  return (
    <svg viewBox={`0 0 ${W} 214`} className="h-72 w-full" role="img" aria-label="Daily candles with EMA 20 and EMA 62">
      <rect x="0" y="0" width={W} height="214" rx="12" fill="#f6fbfb" />
      {ticks.map((tick) => (
        <g key={tick}>
          <line x1={PAD_L} x2={W - PAD_R} y1={yOf(tick)} y2={yOf(tick)} stroke="#d5e4e6" strokeDasharray="3 4" />
          <text x={W - 8} y={yOf(tick) + 4} textAnchor="end" fontSize="11" fill="#5c6e76" fontFamily="IBM Plex Mono, monospace">
            {formatPx(tick)}
          </text>
        </g>
      ))}
      {last != null ? <line x1={PAD_L} x2={W - PAD_R} y1={yOf(last)} y2={yOf(last)} stroke="#0f6e78" strokeDasharray="2 3" strokeOpacity="0.7" /> : null}
      {livePrice != null && livePrice > 0 ? (
        <g>
          <line x1={PAD_L} x2={W - PAD_R} y1={yOf(livePrice)} y2={yOf(livePrice)} stroke="#c4a15a" strokeWidth="1.6" />
          <text x={W - PAD_R - 4} y={Math.max(14, yOf(livePrice) - 4)} textAnchor="end" fontSize="11" fill="#8a6a2f" fontFamily="IBM Plex Mono, monospace">
            Live {formatPx(livePrice)}
          </text>
        </g>
      ) : null}
      {bars.map((bar, i) => {
        const x = PAD_L + i * slot + slot / 2;
        const up = bar.close >= bar.open;
        const color = up ? "#0d7a4b" : "#c43142";
        const body = Math.max(1.4, Math.abs(yOf(bar.open) - yOf(bar.close)));
        const y = Math.min(yOf(bar.open), yOf(bar.close));
        return (
          <g key={bar.time}>
            <line x1={x} x2={x} y1={yOf(bar.high)} y2={yOf(bar.low)} stroke={color} strokeWidth="1.1" />
            <rect x={x - Math.max(1.4, slot * 0.32)} y={y} width={Math.max(2.6, slot * 0.64)} height={body} rx="0.6" fill={color} />
          </g>
        );
      })}
      <path d={pathOf(read.ema20Line, lo, hi, top, height)} fill="none" stroke="#0f6e78" strokeWidth="1.8" />
      <path d={pathOf(read.ema62Line, lo, hi, top, height)} fill="none" stroke="#c4a15a" strokeWidth="1.8" />
    </svg>
  );
}

function LinePane({
  label,
  value,
  lines,
  min,
  max,
  guides,
  bars,
  fromZero,
}: {
  label: string;
  value: string;
  lines: { values: (number | null)[]; color: string }[];
  min: number;
  max: number;
  guides?: number[];
  bars?: (number | null)[];
  fromZero?: boolean;
}) {
  const height = 46;
  const top = 8;
  return (
    <div className="ind-lane grid grid-cols-[10.5rem_1fr_7.2rem] items-center gap-3 border-t border-line/80 px-1 py-1.5">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p>
      <svg viewBox={`0 0 ${W} 62`} className="h-11 w-full" role="img" aria-label={label}>
        {(guides ?? []).map((guide) => {
          const y = top + height - ((guide - min) / (max - min || 1)) * height;
          return <line key={guide} x1={PAD_L} x2={W - PAD_R} y1={y} y2={y} stroke="#e3ebed" strokeDasharray="3 4" />;
        })}
        {bars
          ? bars.map((bar, i) => {
              if (bar == null || bar === 0) return null;
              const inner = W - PAD_L - PAD_R;
              const slot = inner / bars.length;
              const x = PAD_L + i * slot + slot / 2;
              if (fromZero) {
                const h = (Math.abs(bar) / (max - min || 1)) * height;
                return <rect key={i} x={x - 1.2} y={top + height - h} width="2.4" height={Math.max(h, 0.8)} fill="#0f6e78" opacity="0.8" />;
              }
              const mid = top + height / 2;
              const h = (Math.abs(bar) / (Math.max(Math.abs(min), Math.abs(max)) || 1)) * (height / 2);
              return <rect key={i} x={x - 1} y={bar > 0 ? mid - h : mid} width="2" height={Math.max(h, 0.8)} fill={bar > 0 ? "#0d7a4b" : "#c43142"} />;
            })
          : null}
        {lines.map((line) => (
          <path key={line.color} d={pathOf(line.values, min, max, top, height)} fill="none" stroke={line.color} strokeWidth="1.5" />
        ))}
      </svg>
      <p className="rounded-md bg-bg px-2 py-1 text-right font-mono text-xs font-semibold text-fg">{value}</p>
    </div>
  );
}

export function RsiChartPanel({ initialSymbol, quotes = [], onHome, onSymbol }: { initialSymbol: string; quotes?: { symbol: string; price: number; changePct: number }[]; onHome: () => void; onSymbol?: (symbol: string) => void }) {
  const [directory, setDirectory] = useState<{ symbol: string; name: string; sector: string }[]>([]);
  const [query, setQuery] = useState("");
  const [sector, setSector] = useState("ALL");
  const [listOpen, setListOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [read, setRead] = useState<RsiRead | null>(null);
  const [tops, setTops] = useState<{ symbol: string; name: string }[]>([]);
  const cache = useRef(new Map<string, Bar[]>());

  useEffect(() => {
    void getUniverse()
      .then((universe) => setDirectory(universe.items.map((item) => ({ symbol: item.symbol, name: item.name, sector: item.sector }))))
      .catch(() => setDirectory([]));
    void readSnapshot().then((snapshot) => {
      const items = (snapshot?.items ?? []).filter((item) => item.bars.length >= 70);
      for (const item of items) cache.current.set(item.symbol, item.bars);
      setTops(rankRsiNames(items).map((item) => ({ symbol: item.symbol, name: item.name })));
    });
  }, []);

  const sectors = useMemo(() => {
    const names = new Set<string>();
    for (const item of directory) if (item.sector) names.add(item.sector);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [directory]);

  const typed = query.trim().toUpperCase();
  const matches = useMemo(() => {
    if (!typed) return [];
    return directory
      .filter((item) => (sector === "ALL" || item.sector === sector) && (item.symbol.startsWith(typed) || item.name.toUpperCase().includes(typed)))
      .sort((a, b) => Number(b.symbol.startsWith(typed)) - Number(a.symbol.startsWith(typed)) || a.symbol.localeCompare(b.symbol))
      .slice(0, 12);
  }, [directory, sector, typed]);

  async function load(next: string) {
    const symbolNext = next.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(symbolNext)) {
      setError("Enter a symbol such as NML.");
      return;
    }
    setBusy(true);
    setError(null);
    const saved = cache.current.get(symbolNext);
    if (saved) {
      const known = directory.find((item) => item.symbol === symbolNext);
      const chart = readRsiChart(symbolNext, known?.name || symbolNext, saved);
      setRead(chart);
      setError(chart ? null : "Not enough daily history for this symbol.");
      setBusy(false);
      if (chart) onSymbol?.(symbolNext);
      return;
    }
    try {
      const result = await getEodBatch({ data: { symbols: [symbolNext] } });
      const quote = result.quotes[0];
      const bars = quote?.bars ?? [];
      const known = directory.find((item) => item.symbol === symbolNext);
      const chart = readRsiChart(symbolNext, known?.name || symbolNext, bars);
      if (!chart) {
        setRead(null);
        setError(quote?.error || "Not enough daily history for this symbol.");
      } else {
        setRead(chart);
        onSymbol?.(symbolNext);
      }
    } catch (err) {
      setRead(null);
      setError(err instanceof Error ? err.message : "The chart did not load.");
    }
    setBusy(false);
  }

  useEffect(() => {
    const next = initialSymbol.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(next)) return;
    setQuery("");
    void load(next);
    // Load as soon as a symbol is handed in from Live, Scanner or Swing desk.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSymbol]);

  const up = (read?.change ?? 0) > 0;
  const down = (read?.change ?? 0) < 0;
  const statusClass = read?.status === "Long" ? "bg-up text-white" : read?.status === "Weak" ? "bg-down text-white" : "bg-accent text-white";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="sym-bar relative z-30 flex items-center gap-2 border-b border-line px-3 py-3 sm:px-4">
        <button type="button" className="btn-primary inline-flex h-9 shrink-0 items-center justify-center rounded-md px-3 text-sm font-semibold" onClick={onHome}>
          RSI chart
        </button>
        <div className="relative w-36 shrink-0 sm:w-64">
          <input
            aria-label="Symbol or name"
            className="h-9 w-full rounded-md border border-line bg-surface-2 px-3 text-sm text-fg"
            value={query}
            placeholder="Search"
            onChange={(event) => {
              setQuery(event.target.value.toUpperCase());
              setListOpen(true);
            }}
            onFocus={() => setListOpen(true)}
            onBlur={() => window.setTimeout(() => setListOpen(false), 150)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                const next = matches[0]?.symbol || typed;
                setQuery(next);
                setListOpen(false);
                void load(next);
              }
            }}
          />
          {listOpen && typed.length >= 1 && matches.length > 0 ? (
            <ul className="absolute left-0 top-full z-40 mt-1 max-h-72 w-80 overflow-auto rounded-lg border border-line bg-surface shadow-lg" role="listbox">
              {matches.map((item) => (
                <li key={item.symbol}>
                  <button
                    type="button"
                    className="flex w-full items-baseline gap-2 px-3 py-2 text-left hover:bg-surface-2"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setQuery(item.symbol);
                      setListOpen(false);
                      void load(item.symbol);
                    }}
                  >
                    <span className="font-semibold">{item.symbol}</span>
                    <span className="truncate text-xs text-muted">{item.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <select
          aria-label="Sector"
          className="field-sector h-9 max-w-[9.5rem] shrink-0 rounded-md px-2 text-xs font-semibold sm:max-w-none sm:px-3 sm:text-sm"
          value={sector}
          onChange={(event) => setSector(event.target.value)}
        >
          <option value="ALL">All sectors</option>
          {sectors.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-bg px-3 py-3 sm:px-4">
      {!read && tops.length > 0 ? (
        <div className="mb-4">
          <p className="mb-2 text-xs text-muted">Top 5 RSI longs from the 17:00 scan. Separate from the demand zone.</p>
          <ul className="grid max-w-sm gap-2">
            {tops.map((item) => (
              <li key={item.symbol}>
                <button type="button" className="text-2xl font-semibold underline decoration-[#0f6e78] underline-offset-4" onClick={() => void load(item.symbol)}>
                  {item.symbol}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <section className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
        {read ? (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold tracking-wide text-accent">{read.symbol}</p>
                <h2 className="text-xl font-semibold text-fg">{read.name}</h2>
                <div className="mt-2 flex items-center gap-2">
                  <p className="font-mono text-3xl font-semibold text-fg">Rs {formatPx(read.price)}</p>
                  <span className={`rounded-full px-2.5 py-1 font-mono text-sm font-semibold text-white ${up ? "bg-up" : down ? "bg-down" : "bg-fg"}`}>
                    {read.changePct > 0 ? "+" : ""}
                    {formatR(read.changePct)}%
                  </span>
                </div>
                <p className="mt-1 text-sm text-muted">
                  {read.asOf} · Daily · Vol {formatVolume(read.volume)}
                  {quotes.find((item) => item.symbol === read.symbol) ? ` · Live ${formatPx(quotes.find((item) => item.symbol === read.symbol)!.price)}` : ""}
                </p>
              </div>
              <span className={`inline-flex h-10 items-center rounded-full px-4 text-sm font-semibold shadow-sm ${statusClass}`}>{read.status}</span>
            </div>
            {error ? <p className="mt-3 text-sm text-down">{error}</p> : null}
            <div className="mt-4 overflow-hidden rounded-xl border border-line">
              <PricePane read={read} livePrice={quotes.find((item) => item.symbol === read.symbol)?.price ?? null} />
              <div className="flex flex-wrap gap-2 border-t border-line bg-surface-2 px-3 py-2 text-xs">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-2 py-1 font-medium text-accent">
                  <span className="inline-block h-0.5 w-4 bg-accent" /> EMA 20 {fmt(read.ema20)}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-2 py-1 font-medium text-warn">
                  <span className="inline-block h-0.5 w-4 bg-[#c4a15a]" /> EMA 62 {fmt(read.ema62)}
                </span>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
              {[
                ["EMA 20", fmt(read.ema20)],
                ["EMA 62", fmt(read.ema62)],
                ["RSI 14", fmt(read.rsi)],
                ["Stoch RSI", `${fmt(read.stochRsiK)} / ${fmt(read.stochRsiD)}`],
                ["Stochastic", `${fmt(read.stochK)} / ${fmt(read.stochD)}`],
                ["MACD", fmt(read.macd)],
                ["Volume", formatVolume(read.volume)],
              ].map(([label, value]) => (
                <div key={label} className="rounded-xl border border-line bg-surface-2 px-3 py-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p>
                  <p className="mt-1 truncate font-mono text-sm font-semibold text-fg">{value}</p>
                </div>
              ))}
            </div>
            <div className="mt-2">
              <LinePane label="RSI 14" value={fmt(read.rsi)} lines={[{ values: read.rsiLine, color: "#6d5bd0" }]} min={0} max={100} guides={[30, 70]} />
              <LinePane
                label="Stoch RSI"
                value={`${fmt(read.stochRsiK)} / ${fmt(read.stochRsiD)}`}
                lines={[
                  { values: read.stochRsiLine, color: "#2f6fed" },
                  { values: read.stochRsiDLine, color: "#7aa2f7" },
                ]}
                min={0}
                max={100}
                guides={[20, 80]}
              />
              <LinePane
                label="Stochastic"
                value={`${fmt(read.stochK)} / ${fmt(read.stochD)}`}
                lines={[
                  { values: read.stochKLine, color: "#6d5bd0" },
                  { values: read.stochDLine, color: "#1aa6a6" },
                ]}
                min={0}
                max={100}
                guides={[20, 80]}
              />
              <LinePane
                label="MACD"
                value={fmt(read.macd)}
                lines={[{ values: read.macdLine, color: "#0f6e78" }]}
                min={Math.min(0, ...read.macdHist.filter((n): n is number => n != null), ...read.macdLine.filter((n): n is number => n != null))}
                max={Math.max(0, ...read.macdHist.filter((n): n is number => n != null), ...read.macdLine.filter((n): n is number => n != null))}
                bars={read.macdHist}
              />
              <LinePane
                label="Volume"
                value={formatVolume(read.volume)}
                lines={[]}
                min={0}
                max={Math.max(...read.bars.map((bar) => bar.volume), 1)}
                bars={read.bars.map((bar) => bar.volume)}
                fromZero
              />
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-3">
              <section className="rounded-xl border border-[#b7ddd2] tint-up px-3 py-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-accent">Watch</h3>
                <p className="mt-1 font-mono text-lg text-fg">{read.watch.length > 0 ? read.watch.map((level) => formatPx(level)).join("  ") : "—"}</p>
              </section>
              <section className="rounded-xl border border-[#f0c2c8] tint-down px-3 py-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-down">Stop</h3>
                <p className="mt-1 font-mono text-lg text-down">{read.stop == null ? "—" : formatPx(read.stop)}</p>
              </section>
              <section className="rounded-xl border border-[#b7ddd2] tint-up px-3 py-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-up">Supply</h3>
                <p className="mt-1 font-mono text-lg text-up">{read.supply.length > 0 ? read.supply.map((level) => formatPx(level)).join("  ") : "—"}</p>
              </section>
            </div>
            <p className="mt-3 text-sm text-muted">{read.note}</p>
          </>
        ) : (
          <p className="py-10 text-center text-sm text-muted">{busy ? "Reading daily prices." : error || "Search a name above."}</p>
        )}
      </section>
      </div>
    </div>
  );
}
