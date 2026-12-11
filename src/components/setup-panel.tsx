import { useEffect, useMemo, useRef, useState } from "react";
import type { Bar } from "@/lib/bars";
import { circuitFor, circuitPctLabel } from "@/lib/circuit";
import { formatInt, formatPx, formatR } from "@/lib/format";
import { getEodBatch, getUniverse } from "@/lib/psx.functions";
import { readSnapshot } from "@/lib/idb";
import { readRsiChart } from "@/lib/rsi-chart";

type Read = {
  symbol: string;
  name: string;
  sector: string;
  asOf: string;
  price: number;
  changePct: number;
  volume: string;
  zoneLow: number;
  zoneHigh: number;
  inZone: boolean;
  above: boolean;
  lowerCaps: number;
  remaining: number;
  expectedFrom: number;
  expectedTo: number;
  sessions: { date: string; today: boolean; pct: number; price: number }[];
  caps: { price: number; pct: number }[];
};

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function percentile(sorted: number[], p: number) {
  if (sorted.length === 0) return 0;
  const index = (sorted.length - 1) * p;
  const low = Math.floor(index);
  const high = Math.ceil(index);
  if (low === high) return sorted[low] ?? 0;
  const weight = index - low;
  return (sorted[low] ?? 0) * (1 - weight) + (sorted[high] ?? 0) * weight;
}

export function buildRead(symbol: string, name: string, sector: string, bars: Bar[]): Read | null {
  if (bars.length < 30) return null;
  const window = bars.slice(-30);
  const last = bars[bars.length - 1]!;
  const prev = bars[bars.length - 2]!;
  const price = last.close;
  const changePct = prev.close > 0 ? ((price - prev.close) / prev.close) * 100 : 0;
  const lows = window.map((bar) => bar.low).sort((a, b) => a - b);
  const zoneLow = round2(percentile(lows, 0.2));
  const shelf = window
    .map((bar) => bar.high)
    .filter((high) => high >= zoneLow && high <= price * 1.12)
    .sort((a, b) => a - b);
  let zoneHigh = round2(shelf.length > 0 ? shelf[Math.floor(shelf.length / 2)]! : percentile(lows, 0.45));
  if (zoneHigh < zoneLow) zoneHigh = zoneLow;
  const inZone = price >= zoneLow && price <= zoneHigh;
  const above = price > zoneHigh;
  let lowerCaps = 0;
  for (let i = 1; i < window.length; i += 1) {
    const before = window[i - 1]!.close;
    const day = window[i]!.time;
    if (before > 0 && window[i]!.low <= before - circuitFor(day, before)) lowerCaps += 1;
  }
  const remaining = price <= zoneLow ? 0 : Math.max(0, Math.ceil(Math.log(zoneLow / price) / Math.log(0.9)));
  const swingHigh = Math.max(...window.map((bar) => bar.high));
  let steps = 0;
  let cursor = price;
  while (cursor < swingHigh && steps < 8) {
    cursor *= 1.1;
    steps += 1;
  }
  const expectedFrom = Math.max(1, steps || 1);
  const expectedTo = expectedFrom + 1;
  const caps = [1, 2, 3, 4, 5].map((step) => {
    const level = round2(price * 1.1 ** step);
    return { price: level, pct: round2((level / price - 1) * 100) };
  });
  const recent = bars.slice(-8);
  const sessions = recent.map((bar, index) => {
    const prior = index === 0 ? bars[bars.length - 9] : recent[index - 1];
    const base = prior?.close ?? bar.open;
    const pct = base > 0 ? ((bar.close - base) / base) * 100 : 0;
    return { date: bar.time.slice(5), today: index === recent.length - 1, pct, price: bar.close };
  });
  return {
    symbol,
    name,
    sector,
    asOf: last.time,
    price,
    changePct,
    volume: formatInt(last.volume),
    zoneLow,
    zoneHigh,
    inZone,
    above,
    lowerCaps,
    remaining,
    expectedFrom,
    expectedTo,
    sessions,
    caps,
  };
}

/** Demand-zone names only. Does not look at the RSI chart. */
export function rankDemandNames(items: { symbol: string; name: string; sector: string; bars: Bar[] }[]) {
  const scored = items
    .map((item) => ({ item, zone: buildRead(item.symbol, item.name, item.sector, item.bars) }))
    .filter((row) => row.zone != null && (row.zone.inZone || row.zone.remaining <= 2));
  scored.sort(
    (a, b) =>
      Number(b.zone?.inZone) - Number(a.zone?.inZone) ||
      (a.zone?.remaining ?? 9) - (b.zone?.remaining ?? 9) ||
      (b.zone?.lowerCaps ?? 0) - (a.zone?.lowerCaps ?? 0) ||
      a.item.symbol.localeCompare(b.item.symbol),
  );
  return scored.slice(0, 5).map((row) => row.item);
}

/** RSI-chart longs only. Does not look at the demand zone. */
export function rankRsiNames(items: { symbol: string; name: string; sector: string; bars: Bar[] }[]) {
  const scored = items
    .map((item) => ({ item, chart: readRsiChart(item.symbol, item.name, item.bars) }))
    .filter((row) => row.chart?.status === "Long");
  scored.sort((a, b) => (b.chart?.rsi ?? 0) - (a.chart?.rsi ?? 0) || a.item.symbol.localeCompare(b.item.symbol));
  return scored.slice(0, 5).map((row) => row.item);
}

export function SetupPanel({ initialSymbol = "", quotes = [], onHome, onSymbol }: { initialSymbol?: string; quotes?: { symbol: string; price: number; changePct: number }[]; onHome: () => void; onSymbol?: (symbol: string) => void }) {
  const [directory, setDirectory] = useState<{ symbol: string; name: string; sector: string }[]>([]);
  const [query, setQuery] = useState("");
  const [sector, setSector] = useState("ALL");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [tops, setTops] = useState<{ symbol: string; name: string; sector: string; bars: Bar[] }[]>([]);
  const [read, setRead] = useState<Read | null>(null);
  const cache = useRef(new Map<string, { symbol: string; name: string; sector: string; bars: Bar[] }>());

  useEffect(() => {
    void getUniverse()
      .then((universe) => setDirectory(universe.items.map((item) => ({ symbol: item.symbol, name: item.name, sector: item.sector }))))
      .catch(() => setDirectory([]));
    void readSnapshot().then((snapshot) => {
      const items = (snapshot?.items ?? []).filter((item) => item.bars.length >= 30);
      for (const item of items) cache.current.set(item.symbol, item);
      setTops(rankDemandNames(items));
      setChecked(true);
    });
  }, []);

  const typed = query.trim().toUpperCase();
  const sectors = useMemo(() => {
    const names = new Set<string>();
    for (const item of directory) if (item.sector) names.add(item.sector);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [directory]);
  const matches = useMemo(() => {
    if (!typed) return [];
    return directory
      .filter((item) => (sector === "ALL" || item.sector === sector) && (item.symbol.startsWith(typed) || item.name.toUpperCase().includes(typed)))
      .sort((a, b) => Number(b.symbol.startsWith(typed)) - Number(a.symbol.startsWith(typed)) || a.symbol.localeCompare(b.symbol))
      .slice(0, 12);
  }, [directory, sector, typed]);

  function openSaved(symbol: string) {
    const item = cache.current.get(symbol);
    if (!item) return;
    setQuery(symbol);
    setRead(buildRead(item.symbol, item.name, item.sector, item.bars));
    onSymbol?.(symbol);
  }

  async function load(symbol: string, fillSearch = true) {
    const next = symbol.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(next)) return;
    if (fillSearch) setQuery(next);
    else setQuery("");
    setOpen(false);
    const cached = cache.current.get(next);
    if (cached && cached.bars.length >= 30) {
      setRead(buildRead(cached.symbol, cached.name, cached.sector, cached.bars));
      onSymbol?.(next);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await getEodBatch({ data: { symbols: [next] } });
      const quote = result.quotes[0];
      const meta = directory.find((item) => item.symbol === next);
      const built = buildRead(next, meta?.name || next, meta?.sector || "", quote?.bars ?? []);
      if (!built) {
        setRead(null);
        setError(quote?.error || "Not enough daily history for this symbol.");
      } else {
        setRead(built);
        onSymbol?.(next);
      }
    } catch (err) {
      setRead(null);
      setError(err instanceof Error ? err.message : "The setup did not load.");
    }
    setBusy(false);
  }

  useEffect(() => {
    if (initialSymbol) void load(initialSymbol, false);
    // Open the symbol handed in from Live or Scanner.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSymbol]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="sym-bar relative z-30 flex items-center gap-2 border-b border-line px-3 py-3 sm:px-4">
        <button type="button" className="btn-primary inline-flex h-9 shrink-0 items-center justify-center rounded-md px-3 text-sm font-semibold" onClick={onHome}>
          Demand zone
        </button>
        <div className="relative w-36 shrink-0 sm:w-64">
          <input
            aria-label="Symbol or name"
            className="h-9 w-full rounded-md border border-line bg-surface-2 px-3 text-sm text-fg"
            value={query}
            placeholder="Search"
            onChange={(event) => {
              setQuery(event.target.value.toUpperCase());
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => window.setTimeout(() => setOpen(false), 150)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void load(matches[0]?.symbol || typed);
              }
            }}
          />
          {open && typed.length >= 1 && matches.length > 0 ? (
            <ul className="absolute left-0 top-full z-40 mt-1 max-h-72 w-80 overflow-auto rounded-lg border border-line bg-surface shadow-lg" role="listbox">
              {matches.map((item) => (
                <li key={item.symbol}>
                  <button
                    type="button"
                    className="flex w-full items-baseline gap-2 px-3 py-2 text-left hover:bg-surface-2"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void load(item.symbol)}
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
        {busy ? <p className="mb-3 text-sm text-muted">Reading daily prices.</p> : null}
        {error ? <p className="mb-3 text-sm text-down">{error}</p> : null}
        {read ? (
          <Dispatch read={read} livePrice={quotes.find((item) => item.symbol === read.symbol)?.price ?? null} />
        ) : (
          <div>
            {!checked ? <p className="text-sm text-muted">Reading today's scan.</p> : null}
            {checked && tops.length === 0 ? <p className="text-sm text-muted">No demand-zone name in the last 17:00 scan.</p> : null}
            {tops.length > 0 ? <p className="mb-2 text-xs text-muted">Top 5 demand-zone names from the 17:00 scan.</p> : null}
            <ul className="grid max-w-sm gap-2">
              {tops.map((item) => (
                <li key={item.symbol}>
                  <button type="button" className="text-2xl font-semibold underline decoration-[#0f6e78] underline-offset-4" onClick={() => openSaved(item.symbol)}>
                    {item.symbol}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

function Dispatch({ read, livePrice }: { read: Read; livePrice?: number | null }) {
  const up = read.changePct > 0;
  const badge = read.inZone ? "In demand zone" : read.above ? "Above demand zone" : "Below demand zone";
  const badgeClass = read.inZone ? "border-[#b7ddd2] tint-up text-up" : "border-[#ead7a4] tint-warn text-warn";
  return (
    <article className="rounded-2xl border border-line bg-surface p-3 shadow-sm sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold tracking-[0.12em] text-accent">DEMAND ZONE · {read.asOf}</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h3 className="text-4xl font-semibold">{read.symbol}</h3>
            <span className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${badgeClass}`}>{badge}</span>
          </div>
          <p className="mt-1 max-w-3xl text-xs text-muted">
            {read.name}
            {read.sector ? ` · ${read.sector}` : ""} · Volume {read.volume} · Settings: 30d / Standard / Balanced
          </p>
        </div>
        <div className="text-right">
          <p className="font-mono text-3xl font-semibold">PKR {formatPx(read.price)}</p>
          {livePrice != null && livePrice > 0 ? <p className="font-mono text-sm text-warn">Live {formatPx(livePrice)}</p> : null}
          <p className={`font-mono text-sm ${up ? "text-up" : "text-down"}`}>
            {read.changePct > 0 ? "+" : ""}
            {formatR(read.changePct)}% (PSX daily limit ±{circuitPctLabel(read.asOf)}, or Re 1 if wider)
          </p>
        </div>
      </div>
      <section className="mt-3 grid gap-3 rounded-xl border border-line bg-bg p-3 lg:grid-cols-2">
        <div>
          <h4 className="text-sm font-semibold text-accent">Demand zone accumulation plan</h4>
          <p className="mt-2 text-sm leading-6">
            {read.inZone
              ? `Inside the demand zone at Rs ${formatPx(read.zoneLow)}–${formatPx(read.zoneHigh)}, with ${read.remaining} lower caps remaining.`
              : read.above
                ? `Price is above the demand zone at Rs ${formatPx(read.zoneLow)}–${formatPx(read.zoneHigh)}. About ${read.remaining} lower caps would reach it.`
                : `Price is still under the demand zone at Rs ${formatPx(read.zoneLow)}–${formatPx(read.zoneHigh)}.`}
          </p>
        </div>
        <p className="text-sm leading-6 text-up lg:text-right">
          Position for an expected {read.expectedFrom}–{read.expectedTo} upper caps as price recovers.
        </p>
      </section>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Recent lower caps" value={`${read.lowerCaps} LC`} note="Sessions whose low reached that day's lower circuit in 30 days" />
        <Stat label="Max remaining" value={String(read.remaining)} note={read.remaining === 0 ? "No lower caps left" : "Lower caps left to the zone"} />
        <Stat label="Demand zone entry" value={`${formatPx(read.zoneLow)} – ${formatPx(read.zoneHigh)}`} note="PKR" />
        <Stat label="Expected upper caps" value={`${read.expectedFrom} – ${read.expectedTo} UC`} note="Recovery path potential" />
      </div>
      <section className="mt-4">
        <h4 className="text-sm font-semibold">Recent daily sessions (last 8)</h4>
        <div className="session-rail mt-2 flex gap-2 overflow-x-auto pb-1">
          {read.sessions.map((session) => (
            <div key={session.date} className={`min-w-[6.2rem] rounded-xl border px-2 py-2 text-center ${session.today ? "border-[#0f6e78] bg-surface-2" : "border-line bg-bg"}`}>
              <p className="text-xs text-muted">{session.today ? "Today" : session.date}</p>
              <p className={`font-mono text-sm font-semibold ${session.pct >= 0 ? "text-up" : "text-down"}`}>
                {session.pct > 0 ? "+" : ""}
                {formatR(session.pct)}%
              </p>
              <p className="font-mono text-xs">{formatPx(session.price)}</p>
            </div>
          ))}
        </div>
      </section>
      <section className="mt-4">
        <h4 className="text-sm font-semibold">Upper cap path from the current price of {formatPx(read.price)}</h4>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {read.caps.map((cap, index) => (
            <div key={cap.price} className="rounded-xl border border-line bg-bg px-3 py-3">
              <p className="text-xs font-semibold text-accent">UC {index + 1}</p>
              <p className="mt-1 font-mono text-lg font-semibold">PKR {formatPx(cap.price)}</p>
              <p className="font-mono text-xs text-up">
                +{formatR(cap.pct)}% from {formatPx(read.price)}
              </p>
            </div>
          ))}
        </div>
      </section>
    </article>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-xl border border-line bg-bg px-3 py-3">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-1 font-mono text-xl font-semibold">{value}</p>
      <p className="mt-1 text-xs text-muted">{note}</p>
    </div>
  );
}
