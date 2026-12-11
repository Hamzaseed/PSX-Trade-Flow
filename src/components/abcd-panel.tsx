import { useEffect, useMemo, useState } from "react";
import type { AbcdRead } from "@/lib/abcd";
import { rankAbcd, readAbcd } from "@/lib/abcd";
import { formatPx, formatR } from "@/lib/format";
import { readSnapshot } from "@/lib/idb";
import { getEodBatch, getUniverse } from "@/lib/psx.functions";

const W = 760;
const H = 430;
const PRICE_TOP = 16;
const PRICE_H = 300;
const RSI_TOP = 340;
const RSI_H = 74;

function px(price: number, min: number, max: number) {
  const span = max - min || 1;
  return PRICE_TOP + ((max - price) / span) * PRICE_H;
}

function AbcdChart({ read, livePrice }: { read: AbcdRead; livePrice?: number | null }) {
  const start = read.points[0] ? Math.max(0, read.points[0].index - 8) : Math.max(0, read.bars.length - 140);
  const slice = read.bars.slice(start);
  const lows = slice.map((bar) => bar.low);
  const highs = slice.map((bar) => bar.high);
  const extra = [read.dPrice, read.stop, livePrice, ...read.fibs.map((item) => item.price)].filter((item): item is number => item != null && item > 0);
  const min = Math.min(...lows, ...extra);
  const max = Math.max(...highs, ...extra);
  const pad = (max - min) * 0.08 || 1;
  const lo = min - pad;
  const hi = max + pad;
  const slot = (W - 78) / Math.max(slice.length, 1);
  const xOf = (index: number) => 8 + (index - start) * slot + slot / 2;
  const rsiOf = (value: number) => RSI_TOP + ((100 - value) / 100) * RSI_H;
  const a = read.points.find((point) => point.name === "A");
  const b = read.points.find((point) => point.name === "B");
  const c = read.points.find((point) => point.name === "C");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${read.symbol} ABCD study`}>
      <rect width={W} height={H} fill="#f6fbfb" />
      {[30, 50, 70].map((value) => (
        <line key={value} x1="8" x2={W - 70} y1={rsiOf(value)} y2={rsiOf(value)} stroke="#d5e0e3" strokeDasharray="3 3" />
      ))}
      {slice.map((bar, index) => {
        const x = 8 + index * slot + slot * 0.2;
        const up = bar.close >= bar.open;
        const color = up ? "#0d7a4b" : "#c43142";
        const y1 = px(Math.max(bar.open, bar.close), lo, hi);
        const y2 = px(Math.min(bar.open, bar.close), lo, hi);
        return (
          <g key={bar.time}>
            <line x1={x + slot * 0.3} x2={x + slot * 0.3} y1={px(bar.high, lo, hi)} y2={px(bar.low, lo, hi)} stroke={color} strokeWidth="1" />
            <rect x={x} y={y1} width={Math.max(slot * 0.6, 1)} height={Math.max(y2 - y1, 1)} fill={color} />
          </g>
        );
      })}
      {read.fibs.map((fib) => (
        <g key={fib.ratio}>
          <line x1={a ? xOf(a.index) : 8} x2={c ? xOf(c.index) : W - 78} y1={px(fib.price, lo, hi)} y2={px(fib.price, lo, hi)} stroke="#8aa0a6" strokeDasharray="2 3" />
          <text x="8" y={px(fib.price, lo, hi) - 2} fill="#5c6e76" fontSize="9">{fib.ratio.toFixed(3)} {formatPx(fib.price)}</text>
        </g>
      ))}
      {read.upper ? <rect x={c ? xOf(c.index) : W - 160} y={px(read.upper[0], lo, hi)} width="92" height={Math.max(px(read.upper[1], lo, hi) - px(read.upper[0], lo, hi), 2)} fill="#9c27b0" opacity="0.18" /> : null}
      {read.lower ? <rect x={c ? xOf(c.index) : W - 160} y={px(read.lower[0], lo, hi)} width="92" height={Math.max(px(read.lower[1], lo, hi) - px(read.lower[0], lo, hi), 2)} fill="#9c27b0" opacity="0.18" /> : null}
      {a && b ? <line x1={xOf(a.index)} y1={px(a.price, lo, hi)} x2={xOf(b.index)} y2={px(b.price, lo, hi)} stroke="#0f6e78" strokeWidth="2" /> : null}
      {b && c ? <line x1={xOf(b.index)} y1={px(b.price, lo, hi)} x2={xOf(c.index)} y2={px(c.price, lo, hi)} stroke="#0f6e78" strokeWidth="2" /> : null}
      {c && read.dPrice != null ? <line x1={xOf(c.index)} y1={px(c.price, lo, hi)} x2={W - 78} y2={px(read.dPrice, lo, hi)} stroke="#0f6e78" strokeWidth="2" strokeDasharray="5 4" /> : null}
      {read.targets.map((target) => (
        <line key={target.name} x1={c ? xOf(c.index) : 8} x2={W - 78} y1={px(target.price, lo, hi)} y2={px(target.price, lo, hi)} stroke="#c4a15a" />
      ))}
      {read.stop != null ? <line x1={c ? xOf(c.index) : 8} x2={W - 78} y1={px(read.stop, lo, hi)} y2={px(read.stop, lo, hi)} stroke="#c43142" /> : null}
      {livePrice != null && livePrice > 0 ? (
        <g>
          <line x1="8" x2={W - 78} y1={px(livePrice, lo, hi)} y2={px(livePrice, lo, hi)} stroke="#c4a15a" strokeWidth="1.6" />
          <text x={W - 82} y={Math.max(12, px(livePrice, lo, hi) - 4)} textAnchor="end" fill="#8a6a2f" fontSize="11" fontFamily="IBM Plex Mono, monospace">Live {formatPx(livePrice)}</text>
        </g>
      ) : null}
      {read.points.map((point) => (
        <text key={point.name} x={xOf(point.index)} y={point.name === "B" ? px(point.price, lo, hi) - 6 : px(point.price, lo, hi) + 12} fill="#0f6e78" fontSize="11" fontWeight="700" textAnchor="middle">{point.name}</text>
      ))}
      {read.rsiLine.slice(start).map((value, index) => {
        const next = read.rsiLine[start + index + 1];
        if (value == null || next == null) return null;
        return <line key={`r${index}`} x1={xOf(start + index)} y1={rsiOf(value)} x2={xOf(start + index + 1)} y2={rsiOf(next)} stroke="#9c27b0" strokeWidth="1.4" />;
      })}
      {read.rsiMaLine.slice(start).map((value, index) => {
        const next = read.rsiMaLine[start + index + 1];
        if (value == null || next == null) return null;
        return <line key={`m${index}`} x1={xOf(start + index)} y1={rsiOf(value)} x2={xOf(start + index + 1)} y2={rsiOf(next)} stroke="#c4a15a" strokeWidth="1.4" />;
      })}
    </svg>
  );
}

export function AbcdPanel({ initialSymbol, quotes = [], onHome, onSymbol }: { initialSymbol: string; quotes?: { symbol: string; price: number; changePct: number }[]; onHome: () => void; onSymbol?: (symbol: string) => void }) {
  const [directory, setDirectory] = useState<{ symbol: string; name: string; sector: string }[]>([]);
  const [query, setQuery] = useState("");
  const [sector, setSector] = useState("ALL");
  const [listOpen, setListOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [read, setRead] = useState<AbcdRead | null>(null);
  const [setups, setSetups] = useState<AbcdRead[]>([]);
  const [scanDate, setScanDate] = useState("");
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    void getUniverse()
      .then((universe) => setDirectory(universe.items.map((item) => ({ symbol: item.symbol, name: item.name, sector: item.sector }))))
      .catch(() => setDirectory([]));
    void readSnapshot().then((snapshot) => {
      const items = (snapshot?.items ?? []).filter((item) => item.bars.length >= 40);
      setSetups(rankAbcd(items));
      setScanDate(snapshot?.asOf ?? "");
      setChecked(true);
    });
  }, []);

  const sectors = useMemo(() => {
    const names = new Set<string>();
    for (const item of directory) if (item.sector) names.add(item.sector);
    return [...names].sort();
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
    const symbol = next.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(symbol)) {
      setError("Enter a symbol.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await getEodBatch({ data: { symbols: [symbol] } });
      const quote = result.quotes[0];
      const known = directory.find((item) => item.symbol === symbol);
      const chart = readAbcd(symbol, known?.name || symbol, quote?.bars ?? []);
      setRead(chart);
      setError(chart ? null : quote?.error || "Not enough daily history for this symbol.");
      if (chart) onSymbol?.(symbol);
    } catch (err) {
      setRead(null);
      setError(err instanceof Error ? err.message : "The study did not load.");
    }
    setBusy(false);
  }

  useEffect(() => {
    const next = initialSymbol.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(next)) return;
    setQuery("");
    void load(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSymbol]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="sym-bar relative z-30 flex items-center gap-2 border-b border-line px-3 py-3 sm:px-4">
        <button type="button" className="btn-primary inline-flex h-9 shrink-0 items-center justify-center rounded-md px-3 text-sm font-semibold" onClick={onHome}>ABCD</button>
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
            <ul className="absolute left-0 top-full z-40 mt-1 max-h-72 w-80 overflow-auto rounded-lg border border-line bg-surface shadow-lg">
              {matches.map((item) => (
                <li key={item.symbol}>
                  <button type="button" className="flex w-full items-baseline gap-2 px-3 py-2 text-left hover:bg-surface-2" onMouseDown={(event) => event.preventDefault()} onClick={() => { setQuery(item.symbol); setListOpen(false); void load(item.symbol); }}>
                    <span className="font-semibold">{item.symbol}</span>
                    <span className="truncate text-xs text-muted">{item.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <select aria-label="Sector" className="field-sector h-9 max-w-[9.5rem] shrink-0 rounded-md px-2 text-xs font-semibold" value={sector} onChange={(event) => setSector(event.target.value)}>
          <option value="ALL">All sectors</option>
          {sectors.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        {setups.length > 0 ? <span className="shrink-0 text-xs text-muted">{setups.length} setups{scanDate ? ` · ${scanDate}` : ""}</span> : null}
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-bg px-3 py-3 sm:px-4">
        {busy ? <p className="mb-3 text-sm text-muted">Reading daily prices.</p> : null}
        {error ? <p className="mb-3 text-sm text-down">{error}</p> : null}
        {checked && setups.length > 0 ? (
          <div className="mb-3 flex flex-wrap gap-2">
            {setups.map((item) => (
              <button
                key={item.symbol}
                type="button"
                className={`rounded-full px-3 py-1 text-sm ${read?.symbol === item.symbol ? "btn-primary" : "btn-secondary"}`}
                onClick={() => {
                  setQuery(item.symbol);
                  setRead(item);
                  setError(null);
                  onSymbol?.(item.symbol);
                }}
              >
                {item.symbol}
              </button>
            ))}
          </div>
        ) : null}
        {!checked ? <p className="mb-3 text-sm text-muted">Reading the last scan.</p> : null}
        {checked && setups.length === 0 && !read ? <p className="mb-3 text-sm text-muted">No confirmed ABCD setup in the last scan. Run the scanner after 17:00, then open this tab again.</p> : null}
        {read ? (
          <section className="rounded-2xl border border-line bg-surface p-3 shadow-sm sm:p-4">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-xs font-semibold tracking-[0.14em] text-accent">MAJOR SWING</p>
                <h2 className="text-2xl font-semibold">{read.symbol} <span className="font-mono text-lg font-medium text-muted">{formatPx(read.price)}</span>{quotes.find((item) => item.symbol === read.symbol) ? <span className="ml-2 font-mono text-base text-warn">Live {formatPx(quotes.find((item) => item.symbol === read.symbol)!.price)}</span> : null}</h2>
                <p className="text-sm text-muted">{read.name} · {read.asOf} · RSI {read.rsi == null ? "—" : formatR(read.rsi)} · SMA {read.rsiMa == null ? "—" : formatR(read.rsiMa)}</p>
              </div>
              <p className={`max-w-xs text-right text-sm font-medium ${read.valid ? "text-warn" : "text-down"}`}>{read.state}</p>
            </div>
            <AbcdChart read={read} livePrice={quotes.find((item) => item.symbol === read.symbol)?.price ?? null} />
            {read.valid ? (
              <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {read.points.map((point) => (
                  <div key={point.name} className="rounded-xl bg-bg px-3 py-2">
                    <dt className="text-xs text-muted">{point.name}</dt>
                    <dd className="font-mono text-sm">{formatPx(point.price)} · {point.time}</dd>
                  </div>
                ))}
                <div className="rounded-xl bg-bg px-3 py-2">
                  <dt className="text-xs text-muted">BC retrace</dt>
                  <dd className="font-mono text-sm">{read.bc == null ? "—" : read.bc.toFixed(3)}</dd>
                </div>
                <div className="rounded-xl tint-down px-3 py-2">
                  <dt className="text-xs text-muted">Stop · 1.5 ATR under C</dt>
                  <dd className="font-mono text-sm text-down">{read.stop == null ? "—" : formatPx(read.stop)}</dd>
                </div>
                {read.targets.map((target) => (
                  <div key={target.name} className="rounded-xl tint-warn px-3 py-2">
                    <dt className="text-xs text-muted">{target.name}{target.hit ? " · already through" : ""}</dt>
                    <dd className="font-mono text-sm">{formatPx(target.price)}</dd>
                  </div>
                ))}
                <div className="rounded-xl bg-bg px-3 py-2">
                  <dt className="text-xs text-muted">D · 1.2×AB assumption</dt>
                  <dd className="font-mono text-sm">{read.dPrice == null ? "—" : formatPx(read.dPrice)}{read.dBars != null ? ` · ${read.dBars} bars` : ""}</dd>
                </div>
              </dl>
            ) : (
              <>
                {read.watch.length > 0 ? (
                  <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {read.watch.map((point) => (
                      <div key={point.name} className="rounded-xl bg-bg px-3 py-2">
                        <dt className="text-xs text-muted">{point.name} · not a setup</dt>
                        <dd className="font-mono text-sm">{formatPx(point.price)} · {point.time}</dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
                {read.reason ? <p className="mt-3 text-sm text-muted">{read.reason} Levels are not drawn until A, B and C all confirm.</p> : null}
              </>
            )}
            <p className="mt-3 text-xs leading-5 text-muted">{read.note}</p>
          </section>
        ) : !busy ? <p className="text-sm text-muted">Search a symbol. The study uses the same major-swing rules as the Fib + ABCD script.</p> : null}
      </div>
    </div>
  );
}
