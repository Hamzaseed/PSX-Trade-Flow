import { useEffect, useMemo, useState } from "react";
import { formatInt, formatPx, formatR } from "@/lib/format";
import { getPriceHistory, getSessionChart, getUniverse, type PricePoint, type SessionPrint } from "@/lib/psx.functions";

type RangeId = "1D" | "7D" | "1M" | "1Y" | "5Y" | "ALL";
type Name = { symbol: string; name: string; sector: string };

const RANGES: { id: RangeId; label: string }[] = [
  { id: "1D", label: "Today" },
  { id: "7D", label: "7 days" },
  { id: "1M", label: "1 month" },
  { id: "1Y", label: "1 year" },
  { id: "5Y", label: "5 year" },
  { id: "ALL", label: "Listing" },
];

export function HistoryPanel({
  initialSymbol,
  quotes = [],
  onSymbol,
  onHome,
}: {
  initialSymbol: string;
  quotes?: { symbol: string; price: number; changePct: number }[];
  onSymbol?: (symbol: string) => void;
  onHome: () => void;
}) {
  const [directory, setDirectory] = useState<Name[]>([]);
  const [query, setQuery] = useState("");
  const [sector, setSector] = useState("ALL");
  const [listOpen, setListOpen] = useState(false);
  const [range, setRange] = useState<RangeId>("1D");
  const [symbol, setSymbol] = useState("");
  const [name, setName] = useState("");
  const [points, setPoints] = useState<PricePoint[]>([]);
  const [session, setSession] = useState<SessionPrint[]>([]);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    void getUniverse()
      .then((universe) => setDirectory(universe.items.map((item) => ({ symbol: item.symbol, name: item.name, sector: item.sector }))))
      .catch(() => setDirectory([]));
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
      setError("Enter a symbol such as HUBC.");
      return;
    }
    setBusy(true);
    setError(null);
    setHover(null);
    setSession([]);
    setSessionError(null);
    try {
      const history = await getPriceHistory({ data: { symbol: symbolNext } });
      const known = directory.find((item) => item.symbol === symbolNext);
      setSymbol(history.symbol);
      setName(known?.name || symbolNext);
      setPoints(history.points);
      onSymbol?.(history.symbol);
    } catch (err) {
      setPoints([]);
      setSymbol("");
      setError(err instanceof Error ? err.message : "Price history did not load.");
    }
    setBusy(false);
  }

  useEffect(() => {
    const next = initialSymbol.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(next)) return;
    setQuery("");
    setRange("1D");
    void load(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSymbol]);

  useEffect(() => {
    if (range !== "1D" || !symbol) return;
    let stop = false;
    setSessionBusy(true);
    setSessionError(null);
    void getSessionChart({ data: { symbol } })
      .then((result) => {
        if (stop) return;
        setSession(result.prints);
        setSessionBusy(false);
      })
      .catch((err: unknown) => {
        if (stop) return;
        setSession([]);
        setSessionError(err instanceof Error ? err.message : "Today's prices did not load.");
        setSessionBusy(false);
      });
    return () => {
      stop = true;
    };
  }, [range, symbol]);

  const shown = useMemo(
    () => (range === "1D" ? session.map((print) => ({ date: print.time, close: print.price, volume: print.volume })) : windowOf(points, range)),
    [points, range, session],
  );
  const stats = useMemo(() => summarize(shown), [shown]);
  const active = hover != null && shown[hover] ? shown[hover] : shown.at(-1) ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="sym-bar relative z-30 flex items-center gap-2 border-b border-line px-3 py-3 sm:px-4">
        <button type="button" className="btn-primary inline-flex h-9 shrink-0 items-center justify-center rounded-md px-3 text-sm font-semibold" onClick={onHome}>
          Price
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
          {sectors.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-bg px-3 py-3 sm:px-4">
        <section className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold tracking-[0.14em] text-accent">PRICE</p>
              <h2 className="mt-1 text-2xl font-semibold">{symbol || "Search a symbol"}</h2>
              {name && name !== symbol ? <p className="text-sm text-muted">{name}</p> : null}
              <p className="mt-1 max-w-xl text-xs leading-5 text-muted">
                Today is the session tape. 5 year keeps a volume pane under the close. Listing is the price line only, from the first saved session.
              </p>
            </div>
            <div className="range-pills flex flex-wrap gap-2">
              {RANGES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`rounded-full px-3 py-1.5 text-sm ${range === item.id ? "btn-primary" : "btn-secondary"}`}
                  aria-pressed={range === item.id}
                  onClick={() => {
                    setRange(item.id);
                    setHover(null);
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
          {busy || (range === "1D" && sessionBusy) ? <p className="mt-4 text-sm text-muted">Reading the price history.</p> : null}
          {range === "1D" && sessionError ? <p className="mt-4 text-sm text-down">{sessionError}</p> : null}
          {range !== "1D" && error ? <p className="mt-4 text-sm text-down">{error}</p> : null}
          {stats && active ? (
            <>
              <div className="mt-4 flex flex-wrap items-end gap-3">
                <p className="font-mono text-3xl font-semibold">{formatPx(active.close)}</p>
                {quotes.find((item) => item.symbol === symbol) ? <p className="font-mono text-sm text-warn">Live {formatPx(quotes.find((item) => item.symbol === symbol)!.price)}</p> : null}
                <span className={`rounded-full px-2.5 py-1 font-mono text-sm font-semibold text-white ${stats.changePct > 0 ? "bg-up" : stats.changePct < 0 ? "bg-down" : "bg-fg"}`}>
                  {stats.changePct > 0 ? "+" : ""}
                  {formatR(stats.changePct)}%
                </span>
                <p className="text-sm text-muted">
                  {active.date}
                  {active.volume > 0 ? ` · Vol ${formatInt(active.volume)}` : ""}
                </p>
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Stat label="From" value={stats.from} />
                <Stat label="To" value={stats.to} />
                <Stat label="High" value={formatPx(stats.high)} />
                <Stat label="Low" value={formatPx(stats.low)} />
              </dl>
              <HistoryChart points={shown} hover={hover} onHover={setHover} showVolume={range !== "ALL"} />
            </>
          ) : !symbol && !busy ? (
            <p className="mt-6 text-sm text-muted">Type a symbol. Listing is the long price line. Today, 5 year and the shorter ranges sit beside it.</p>
          ) : null}
        </section>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-line bg-bg px-3 py-2">
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-1 font-mono text-sm font-semibold">{value}</dd>
    </div>
  );
}

function HistoryChart({
  points,
  hover,
  onHover,
  showVolume,
}: {
  points: PricePoint[];
  hover: number | null;
  onHover: (index: number | null) => void;
  showVolume: boolean;
}) {
  const width = 760;
  const padL = 8;
  const padR = 58;
  const padT = 16;
  const priceH = showVolume ? 196 : 236;
  const volumeH = showVolume ? 56 : 0;
  const gap = showVolume ? 18 : 0;
  const padB = 22;
  const height = padT + priceH + gap + volumeH + padB;
  const innerW = width - padL - padR;
  const closes = points.map((point) => point.close);
  const min = Math.min(...closes);
  const max = Math.max(...closes);
  const span = max - min || 1;
  const lo = min - span * 0.08;
  const hi = max + span * 0.08;
  const xOf = (index: number) => padL + (points.length <= 1 ? innerW / 2 : (index / (points.length - 1)) * innerW);
  const yOf = (value: number) => padT + priceH - ((value - lo) / (hi - lo || 1)) * priceH;
  const line = points.map((point, index) => `${index === 0 ? "M" : "L"}${xOf(index).toFixed(1)},${yOf(point.close).toFixed(1)}`).join("");
  const area = `${line} L${xOf(points.length - 1).toFixed(1)},${(padT + priceH).toFixed(1)} L${xOf(0).toFixed(1)},${(padT + priceH).toFixed(1)} Z`;
  const up = points[points.length - 1].close >= points[0].close;
  const color = up ? "#0d7a4b" : "#c43142";
  const volumes = showVolume ? volumeBars(points, points.length > 140 ? 90 : points.length) : [];
  const volMax = Math.max(...volumes.map((bar) => bar.volume), 1);
  const volumeTop = padT + priceH + gap;
  const cursor = hover != null ? points[hover] : null;

  return (
    <div className="mt-4">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-80 w-full cursor-crosshair touch-none"
        role="img"
        aria-label={showVolume ? "Close and volume" : "Daily close"}
        onMouseLeave={() => onHover(null)}
        onMouseMove={(event) => {
          const svg = event.currentTarget;
          const ctm = svg.getScreenCTM();
          if (!ctm || points.length === 0) return;
          const point = svg.createSVGPoint();
          point.x = event.clientX;
          point.y = event.clientY;
          const local = point.matrixTransform(ctm.inverse());
          const index = points.length <= 1 ? 0 : Math.round(((local.x - padL) / innerW) * (points.length - 1));
          onHover(Math.max(0, Math.min(points.length - 1, index)));
        }}
      >
        <rect x="0" y="0" width={width} height={height} rx="12" fill="#f3f6f5" />
        {[hi, (hi + lo) / 2, lo].map((tick) => (
          <g key={tick}>
            <line x1={padL} x2={width - padR} y1={yOf(tick)} y2={yOf(tick)} stroke="#d5e4e6" strokeDasharray="3 4" />
            <text x={width - 6} y={yOf(tick) + 4} textAnchor="end" fontSize="11" fill="#5c6e76" fontFamily="IBM Plex Mono, ui-monospace, monospace">
              {formatPx(tick)}
            </text>
          </g>
        ))}
        <path d={area} fill={color} opacity="0.12" />
        <path d={line} fill="none" stroke={color} strokeWidth="2.2" strokeLinejoin="round" />
        {showVolume ? (
          <g>
            <line x1={padL} x2={width - padR} y1={volumeTop - 8} y2={volumeTop - 8} stroke="#d5e4e6" />
            <text x={padL} y={volumeTop - 1} fontSize="10" fill="#5c6e76">
              Volume
            </text>
            {volumes.map((bar, index) => {
              const slot = innerW / volumes.length;
              const h = (bar.volume / volMax) * (volumeH - 8);
              return (
                <rect
                  key={`${bar.date}-${index}`}
                  x={padL + index * slot + 0.6}
                  y={volumeTop + volumeH - h}
                  width={Math.max(1.2, slot - 1.2)}
                  height={Math.max(h, 0.8)}
                  fill={color}
                  opacity="0.55"
                />
              );
            })}
          </g>
        ) : null}
        {cursor && hover != null ? (
          <g>
            <line x1={xOf(hover)} x2={xOf(hover)} y1={padT} y2={padT + priceH} stroke="#0f6e78" strokeDasharray="2 3" />
            <circle cx={xOf(hover)} cy={yOf(cursor.close)} r="3.5" fill={color} />
          </g>
        ) : null}
        <text x={padL} y={height - 6} fontSize="11" fill="#5c6e76">
          {points[0]?.date}
        </text>
        <text x={width - padR} y={height - 6} textAnchor="end" fontSize="11" fill="#5c6e76">
          {points[points.length - 1]?.date}
        </text>
      </svg>
    </div>
  );
}

function windowOf(points: PricePoint[], range: RangeId): PricePoint[] {
  if (range === "ALL" || range === "1D" || points.length === 0) return points;
  if (range === "7D") return points.slice(-7);
  const end = points[points.length - 1].date;
  const days = range === "1M" ? -31 : range === "1Y" ? -366 : -365 * 5 - 2;
  const cut = shiftDate(end, days);
  const next = points.filter((point) => point.date >= cut);
  return next.length >= 2 ? next : points.slice(-2);
}

function shiftDate(ymd: string, days: number): string {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function summarize(points: PricePoint[]) {
  if (points.length < 2) return null;
  const first = points[0];
  const last = points[points.length - 1];
  let high = first.close;
  let low = first.close;
  for (const point of points) {
    if (point.close > high) high = point.close;
    if (point.close < low) low = point.close;
  }
  const changePct = first.close > 0 ? ((last.close - first.close) / first.close) * 100 : 0;
  return { from: first.date, to: last.date, high, low, changePct };
}

function volumeBars(points: PricePoint[], buckets: number) {
  if (points.length <= buckets) return points;
  const size = Math.ceil(points.length / buckets);
  const bars: PricePoint[] = [];
  for (let i = 0; i < points.length; i += size) {
    const slice = points.slice(i, i + size);
    const last = slice[slice.length - 1];
    bars.push({ date: last.date, close: last.close, volume: slice.reduce((sum, point) => sum + point.volume, 0) });
  }
  return bars;
}
