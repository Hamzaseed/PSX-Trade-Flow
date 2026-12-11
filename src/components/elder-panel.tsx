import { useEffect, useMemo, useState } from "react";
import { rankElderLongs, readElder, type ElderRead } from "@/lib/elder";
import { formatPx, formatR } from "@/lib/format";
import { readSnapshot } from "@/lib/idb";
import type { Bar } from "@/lib/bars";

export function ElderPanel({ asOf = "", initialSymbol = "", quotes = [], onSymbol, onHome }: { asOf?: string; initialSymbol?: string; quotes?: { symbol: string; price: number; changePct: number }[]; onSymbol?: (symbol: string) => void; onHome?: () => void }) {
  const [checked, setChecked] = useState(false);
  const [scanDate, setScanDate] = useState("");
  const [longs, setLongs] = useState<ElderRead[]>([]);
  const [query, setQuery] = useState("");
  const [sector, setSector] = useState("ALL");
  const [listOpen, setListOpen] = useState(false);
  const [picked, setPicked] = useState<ElderRead | null>(null);
  const [items, setItems] = useState<{ symbol: string; name: string; sector: string; bars: Bar[] }[]>([]);

  useEffect(() => {
    void readSnapshot().then((snapshot) => {
      const rows = (snapshot?.items ?? []).filter((item) => item.bars.length >= 140);
      setItems(rows);
      setScanDate(snapshot?.asOf ?? asOf);
      setLongs(rankElderLongs(rows));
      setChecked(true);
    });
  }, [asOf]);

  const typed = query.trim().toUpperCase();
  const sectors = useMemo(() => {
    const names = new Set<string>();
    for (const item of items) if (item.sector) names.add(item.sector);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [items]);
  const matches = useMemo(() => {
    if (typed.length < 1) return [];
    return items
      .filter((item) => (sector === "ALL" || item.sector === sector) && (item.symbol.startsWith(typed) || item.name.toUpperCase().includes(typed)))
      .sort((a, b) => Number(b.symbol.startsWith(typed)) - Number(a.symbol.startsWith(typed)) || a.symbol.localeCompare(b.symbol))
      .slice(0, 12);
  }, [items, sector, typed]);

  function openSymbol(symbol: string, fillSearch = true) {
    const next = symbol.trim().toUpperCase();
    const item = items.find((row) => row.symbol === next);
    setQuery(fillSearch ? next : "");
    setPicked(item ? readElder(item.symbol, item.name, item.bars) : null);
    if (next) onSymbol?.(next);
  }

  useEffect(() => {
    const next = initialSymbol.trim().toUpperCase();
    if (!next || items.length === 0) return;
    openSymbol(next, false);
    // Open the symbol handed in from another indicator, but leave the search empty.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSymbol, items]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="sym-bar relative z-30 flex items-center gap-2 border-b border-line px-3 py-3 sm:px-4">
        <button type="button" className="btn-primary inline-flex h-9 shrink-0 items-center justify-center rounded-md px-3 text-sm font-semibold" onClick={onHome}>
          Elder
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
                setListOpen(false);
                openSymbol(next);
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
                      setListOpen(false);
                      openSymbol(item.symbol);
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
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <p className="text-xs text-muted">
          Long swing entries from the {scanDate || asOf || "17:00"} scan. A name is listed only when the weekly tide is up, the daily pullback has turned, and the next buy stop still fits under the ordinary PSX circuit.
        </p>
      </div>
      {picked ? <Verdict read={picked} livePrice={quotes.find((item) => item.symbol === picked.symbol)?.price ?? null} /> : null}
      {!checked ? <p className="text-sm text-muted">Reading the last scan.</p> : null}
      {checked && longs.length === 0 ? <p className="text-sm text-muted">No Elder long in the last scan.</p> : null}
      {longs.length > 0 ? (
        <ul className="grid max-w-3xl gap-2">
          {longs.map((read) => (
            <li key={read.symbol}>
              <button type="button" className="flex w-full items-baseline justify-between gap-3 rounded-xl border border-line bg-surface px-3 py-3 text-left" onClick={() => openSymbol(read.symbol)}>
                <span className="text-lg font-semibold underline decoration-[#0f6e78] underline-offset-4">{read.symbol}</span>
                <span className="font-mono text-sm">{formatPx(read.close)}</span>
                <span className="text-xs text-muted">
                  Buy {formatPx(read.entry)} · Stop {formatPx(read.stop)} · Cap {formatPx(read.target)}
                  {read.riskPct != null ? ` · Risk ${formatR(read.riskPct)}%` : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      </div>
    </div>
  );
}

function Verdict({ read, livePrice }: { read: ElderRead; livePrice?: number | null }) {
  return (
    <article className="mb-4 max-w-3xl rounded-2xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-2xl font-semibold">{read.symbol}</h2>
        <p className={`text-sm font-semibold ${read.long ? "text-up" : "text-down"}`}>{read.long ? "Elder long" : "Not an Elder long"}</p>
      </div>
      <p className="mt-1 font-mono text-sm text-muted">
        {read.asOf} · {formatPx(read.close)} · weekly {read.weeklyImpulse} · daily {read.dailyImpulse}
        {livePrice != null && livePrice > 0 ? ` · Live ${formatPx(livePrice)}` : ""}
      </p>
      <ul className="mt-3 grid gap-1 text-sm leading-6">
        {read.reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
    </article>
  );
}
