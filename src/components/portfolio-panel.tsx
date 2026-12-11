import { useEffect, useMemo, useState, type FormEvent } from "react";
import { readLibrary, writeLibrary, type Book } from "@/lib/idb";
import { formatInt, formatPx, formatR } from "@/lib/format";
import { checkBook, foldBook, type Trade, type TradeSide } from "@/lib/portfolio";
import type { LiveQuote } from "@/lib/psx.functions";
import { getUniverse } from "@/lib/psx.functions";
import type { ScanRow } from "@/lib/scan";
import { karachiStamp } from "@/lib/time";

function pctText(n: number): string {
  return `${n > 0 ? "+" : ""}${(n * 100).toFixed(2)}%`;
}

function money(n: number, withSign = false): string {
  const abs = `Rs ${formatInt(Math.abs(Math.round(n)))}`;
  if (withSign) return n > 0 ? `+${abs}` : n < 0 ? `−${abs}` : abs;
  return n < 0 ? `−${abs}` : abs;
}

export function PortfolioPanel({ live, liveAt, sessionOpen, closes, onOpen }: { live: LiveQuote[]; liveAt: number | null; sessionOpen: boolean; closes: ScanRow[]; onOpen: (symbol: string) => void }) {
  const [books, setBooks] = useState<Book[]>([{ id: "main", name: "Portfolio", trades: [] }]);
  const [active, setActive] = useState("main");
  const [naming, setNaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [draft, setDraft] = useState("");
  const [nameDraft, setNameDraft] = useState("Portfolio");
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"holdings" | "log">("holdings");
  const [sortBy, setSortBy] = useState("value:desc");
  const [side, setSide] = useState<TradeSide>("buy");
  const [symbol, setSymbol] = useState("");
  const [qty, setQty] = useState("");
  const [price, setPrice] = useState("");
  const [at, setAt] = useState(karachiStamp().ymd);
  const [directory, setDirectory] = useState<{ symbol: string; name: string }[]>([]);
  const [listOpen, setListOpen] = useState(false);

  useEffect(() => {
    void getUniverse()
      .then((universe) => setDirectory(universe.items.map((item) => ({ symbol: item.symbol, name: item.name }))))
      .catch(() => setDirectory([]));
  }, []);

  useEffect(() => {
    let stop = false;
    void readLibrary().then((library) => {
      if (stop) return;
      setBooks(library.books);
      setActive(library.active);
      setNameDraft(library.books.find((item) => item.id === library.active)?.name ?? "Portfolio");
      setReady(true);
    });
    return () => {
      stop = true;
    };
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = () => {
      setMenu(null);
      setConfirmDelete(false);
    };
    const id = window.setTimeout(close, 4000);
    window.addEventListener("pointerdown", close);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("pointerdown", close);
    };
  }, [menu, confirmDelete]);

  const trades = books.find((book) => book.id === active)?.trades ?? [];

  const names = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of directory) if (item.name) map.set(item.symbol, item.name);
    for (const row of closes) if (row.name) map.set(row.symbol, row.name);
    for (const quote of live) if (quote.name) map.set(quote.symbol, quote.name);
    return [...map.entries()].map(([symbol, name]) => ({ symbol, name }));
  }, [directory, closes, live]);
  const query = symbol.trim().toUpperCase();
  const exact = names.find((item) => item.symbol === query) ?? null;
  const matches = query.length === 0
    ? []
    : names
        .filter((item) => item.symbol.startsWith(query) || item.name.toUpperCase().includes(query))
        .sort((a, b) => Number(b.symbol.startsWith(query)) - Number(a.symbol.startsWith(query)) || a.symbol.localeCompare(b.symbol))
        .slice(0, 8);

  const marks = useMemo(() => {
    const map = new Map<string, { price: number | null; previous: number | null; name: string; sector: string }>();
    for (const row of closes) map.set(row.symbol, { price: row.close, previous: null, name: row.name, sector: row.sector });
    for (const quote of live) {
      map.set(quote.symbol, { price: quote.price, previous: quote.previous, name: quote.name, sector: quote.sector });
    }
    return map;
  }, [live, closes]);

  const book = useMemo(() => foldBook(trades), [trades]);
  const livePrice = query ? marks.get(query)?.price ?? null : null;

  function beginBuy(nextSymbol: string, nextPrice: number | null) {
    setSide("buy");
    setSymbol(nextSymbol);
    setQty("");
    if (nextPrice != null && nextPrice > 0) setPrice(String(nextPrice));
    setError(null);
  }
  const scans = useMemo(() => {
    const map = new Map<string, ScanRow>();
    for (const row of closes) map.set(row.symbol, row);
    return map;
  }, [closes]);
  const rows = book.positions
    .filter((lot) => lot.qty > 0)
    .map((lot) => {
      const mark = marks.get(lot.symbol);
      const last = mark?.price ?? null;
      const value = last == null ? null : last * lot.qty;
      const pnl = value == null ? null : value - lot.cost;
      const day = last != null && mark?.previous != null ? (last - mark.previous) * lot.qty : null;
      const dayPct = day != null && mark?.previous ? (last! - mark.previous) / mark.previous : null;
      return { ...lot, name: mark?.name ?? lot.symbol, sector: mark?.sector ?? "", last, value, pnl, day, dayPct, scan: scans.get(lot.symbol) ?? null };
    })
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));

  const shown = useMemo(() => {
    const [key, dir] = sortBy.split(":");
    const sign = dir === "asc" ? 1 : -1;
    const numberOf = (row: (typeof rows)[number]) => {
      if (key === "price") return row.last ?? Number.NEGATIVE_INFINITY;
      if (key === "day") return row.day ?? Number.NEGATIVE_INFINITY;
      if (key === "total") return row.pnl == null ? Number.NEGATIVE_INFINITY : row.pnl + row.realized;
      if (key === "qty") return row.qty;
      return row.value ?? Number.NEGATIVE_INFINITY;
    };
    return [...rows].sort((a, b) => (key === "symbol" ? a.symbol.localeCompare(b.symbol) * sign : (numberOf(a) - numberOf(b)) * sign));
  }, [rows, sortBy]);

  const market = rows.reduce((sum, row) => sum + (row.value ?? 0), 0);
  const cost = rows.reduce((sum, row) => sum + row.cost, 0);
  const unrealized = rows.reduce((sum, row) => sum + (row.pnl ?? 0), 0);
  const totalPnl = unrealized + book.realized;
  const day = rows.reduce((sum, row) => sum + (row.day ?? 0), 0);
  const dayBase = rows.reduce((sum, row) => sum + (row.day != null && row.value != null ? row.value - row.day : 0), 0);
  const dayPct = dayBase > 0 ? day / dayBase : null;
  const known = rows.every((row) => row.value != null);

  async function save(next: Trade[]) {
    if (!ready) return;
    const problem = checkBook(next);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    const nextBooks = books.map((book) => (book.id === active ? { ...book, trades: next } : book));
    setBooks(nextBooks);
    try {
      await writeLibrary({ active, books: nextBooks });
    } catch {
      setError("The trade was added, but this browser did not store it.");
    }
  }

  function commitName() {
    if (!ready) return;
    const name = nameDraft.trim();
    const current = books.find((item) => item.id === active);
    if (!current || !name) {
      setNameDraft(current?.name ?? "");
      return;
    }
    const other = books.find((item) => item.id !== active && item.name === name);
    if (other) {
      setActive(other.id);
      setNameDraft(other.name);
      void writeLibrary({ active: other.id, books });
      return;
    }
    if (name === current.name) return;
    const nextBooks = books.map((item) => (item.id === active ? { ...item, name } : item));
    setBooks(nextBooks);
    void writeLibrary({ active, books: nextBooks });
  }

  function addBook() {
    if (!ready) return;
    const name = draft.trim();
    if (!name) return;
    const book: Book = { id: crypto.randomUUID(), name, trades: [] };
    const nextBooks = [...books, book];
    setBooks(nextBooks);
    setActive(book.id);
    setNameDraft(name);
    setDraft("");
    setNaming(false);
    setError(null);
    void writeLibrary({ active: book.id, books: nextBooks });
  }

  function deleteBook() {
    if (!ready) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    const rest = books.filter((item) => item.id !== active);
    const nextBooks = rest.length > 0 ? rest : [{ id: crypto.randomUUID(), name: "Portfolio", trades: [] }];
    const next = nextBooks[0];
    setBooks(nextBooks);
    setActive(next.id);
    setNameDraft(next.name);
    setConfirmDelete(false);
    setMenu(null);
    setError(null);
    void writeLibrary({ active: next.id, books: nextBooks });
  }

  function addTrade(event: FormEvent) {
    event.preventDefault();
    const trade: Trade = {
      id: crypto.randomUUID(),
      at,
      side,
      symbol: symbol.trim().toUpperCase(),
      qty: Number(qty),
      price: Number(price),
      note: "",
      created: Date.now(),
    };
    void save([...trades, trade]);
    if (checkBook([...trades, trade]) == null) {
      setQty("");
      setPrice("");
      const left = foldBook([...trades, trade]).positions.find((lot) => lot.symbol === trade.symbol);
      if (!left || left.qty === 0) setSymbol("");
    }
  }

  function sellOut(symbol: string, qty: number, price: number | null) {
    if (price == null || !(price > 0)) {
      setError(`No live price for ${symbol}, so it was not sold.`);
      return;
    }
    const trade: Trade = {
      id: crypto.randomUUID(),
      at: karachiStamp().ymd,
      side: "sell",
      symbol,
      qty,
      price,
      note: "",
      created: Date.now(),
    };
    void save([...trades, trade]);
  }

  function remove(id: string) {
    void save(trades.filter((trade) => trade.id !== id));
  }

  return (
    <div className="report-desk flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-3 p-3 sm:p-4">
        <header className="report-hero flex flex-wrap items-start justify-between gap-3 rounded-2xl px-4 py-4 sm:px-5">
          <div>
            <p className="text-xs font-semibold tracking-[0.16em] text-[#b7ece8]">PORTFOLIO</p>
            <h2 className="mt-1 text-xl font-semibold tracking-tight sm:text-2xl">{nameDraft || "Portfolio"}</h2>
            <p className="mt-1 text-sm text-[#d5eef0]">{rows.length} holding{rows.length === 1 ? "" : "s"}</p>
          </div>
          <span className="report-pill rounded-full px-3 py-1 text-xs font-medium">{liveStamp(liveAt, sessionOpen)}</span>
        </header>
        <div className="grid gap-2 sm:grid-cols-4">
          <Stat label="Market value" value={known ? money(market) : "—"} hint={liveStamp(liveAt, sessionOpen)} />
          <Stat label="Day's P&L" value={money(day, true)} pnl={day} hint={dayPct == null ? "" : pctText(dayPct)} />
          <Stat label="Total P&L" value={known ? money(totalPnl, true) : "—"} pnl={totalPnl} hint={cost > 0 && known ? `${((totalPnl / cost) * 100).toFixed(1)}%` : ""} />
          <Stat label="Cost" value={money(cost)} hint={`Realised ${money(book.realized, true)}`} />
        </div>
        <form className="flex flex-nowrap items-center gap-2 overflow-x-auto" onSubmit={(event) => { event.preventDefault(); if (naming) addBook(); else addTrade(event); }}>
          {naming ? (
            <>
              <input className="field h-10 w-36 shrink-0" aria-label="New portfolio name" placeholder="Name" value={draft} onChange={(event) => setDraft(event.target.value)} />
              <button type="button" className="report-hero h-10 shrink-0 rounded-full px-4 text-sm font-semibold disabled:opacity-50" disabled={!ready} onClick={addBook}>Add</button>
            </>
          ) : (
            <>
              <input
                className="field h-10 w-40 shrink-0 font-semibold"
                aria-label="Portfolio name"
                list="portfolio-names"
                value={nameDraft}
                onChange={(event) => setNameDraft(event.target.value)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  if (!ready) return;
                  setConfirmDelete(false);
                  setMenu({ x: event.clientX, y: event.clientY });
                }}
                onBlur={commitName}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  commitName();
                }}
              />
              <datalist id="portfolio-names">
                {books.map((item) => (
                  <option key={item.id} value={item.name} />
                ))}
              </datalist>
              <button type="button" className="report-stat h-10 w-10 shrink-0 rounded-xl text-lg font-semibold" aria-label="Add portfolio" disabled={!ready} onClick={() => { setDraft(""); setConfirmDelete(false); setMenu(null); setNaming(true); }}>+</button>
            </>
          )}
          <div className="flex h-10 w-28 shrink-0 overflow-hidden rounded-xl">
            {(["buy", "sell"] as const).map((item) => (
              <button key={item} type="button" className={`flex-1 text-sm font-semibold capitalize ${side === item ? "report-hero" : "report-stat"}`} aria-pressed={side === item} onClick={() => setSide(item)}>
                {item}
              </button>
            ))}
          </div>
          <div className="relative w-52 shrink-0">
            <input
              className="field h-10 w-full pr-24 font-semibold"
              aria-label="Symbol"
              aria-autocomplete="list"
              aria-expanded={listOpen && matches.length > 0}
              placeholder="Symbol"
              value={symbol}
              onChange={(event) => {
                const next = event.target.value.toUpperCase();
                setSymbol(next);
                setListOpen(true);
                const mark = marks.get(next.trim());
                if (mark?.price && price === "") setPrice(String(mark.price));
              }}
              onFocus={() => setListOpen(true)}
              onBlur={() => window.setTimeout(() => setListOpen(false), 150)}
            />
            {exact ? <span className="pointer-events-none absolute top-1/2 right-2 max-w-24 -translate-y-1/2 truncate text-xs text-[var(--rd-muted)]">{exact.name}</span> : null}
            {listOpen && matches.length > 0 ? (
              <ul className="report-card absolute left-0 top-full z-20 mt-1 max-h-56 w-full overflow-auto rounded-xl" role="listbox">
                {matches.map((item) => (
                  <li key={item.symbol}>
                    <button
                      type="button"
                      className="flex w-full items-baseline gap-2 px-3 py-2 text-left hover:bg-[var(--rd-bg)]"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setSymbol(item.symbol);
                        setListOpen(false);
                        const mark = marks.get(item.symbol);
                        if (mark?.price) setPrice(String(mark.price));
                        if (side !== "sell") return;
                        const lot = book.positions.find((held) => held.symbol === item.symbol && held.qty > 0);
                        if (lot) setQty(String(lot.qty));
                      }}
                    >
                      <span className="font-semibold">{item.symbol}</span>
                      <span className="truncate text-xs text-[var(--rd-muted)]">{item.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <input className="field h-10 w-24 shrink-0" aria-label="Shares" placeholder="Shares" inputMode="numeric" value={qty} onChange={(event) => setQty(event.target.value)} />
          <div className="relative w-40 shrink-0">
            <input className="field h-10 w-full pr-16" aria-label="Price" placeholder="Price" inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} />
            {query && livePrice != null ? <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-xs text-[var(--rd-muted)]">{formatPx(livePrice)}</span> : null}
          </div>
          <input className="field h-10 w-36 shrink-0" aria-label="Trade date" type="date" value={at} onChange={(event) => setAt(event.target.value)} />
          <button className="report-hero h-10 shrink-0 rounded-full px-4 text-sm font-semibold disabled:opacity-50" type="submit" disabled={!ready}>Add trade</button>
          <button type="button" className={`${view === "holdings" ? "report-hero" : "report-stat"} h-10 shrink-0 rounded-xl px-3 text-sm font-semibold`} aria-pressed={view === "holdings"} onClick={() => setView("holdings")}>Holdings</button>
          <button type="button" className={`${view === "log" ? "report-hero" : "report-stat"} h-10 shrink-0 rounded-xl px-3 text-sm font-semibold`} aria-pressed={view === "log"} onClick={() => setView("log")}>Trade log</button>
          <select aria-label="Sort holdings" className="field h-10 shrink-0" value={sortBy} onChange={(event) => setSortBy(event.target.value)}>
            <option value="value:desc">Market value</option>
            <option value="day:desc">Day P&L high</option>
            <option value="day:asc">Day P&L low</option>
            <option value="total:desc">Total P&L high</option>
            <option value="total:asc">Total P&L low</option>
            <option value="price:desc">Price</option>
            <option value="qty:desc">Shares</option>
            <option value="symbol:asc">Symbol</option>
          </select>
        </form>
      </div>
      {menu ? (
        <div
          className="report-card fixed z-50 min-w-36 rounded-xl py-1"
          style={{ left: menu.x, top: menu.y }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button type="button" className="block w-full px-3 py-2 text-left text-sm text-down hover:bg-[var(--rd-bg)]" onClick={deleteBook}>
            {confirmDelete ? "Confirm delete" : "Delete"}
          </button>
        </div>
      ) : null}
      {error ? <p className="shrink-0 px-4 pb-2 text-sm text-down">{error}</p> : null}

      {view === "holdings" ? (
        rows.length === 0 ? (
          <p className="px-4 text-sm text-[var(--rd-muted)]">No shares in hand. Add a buy and it stays in this browser.</p>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3 px-3 pb-3 sm:px-4">
            <div className="report-card shrink-0 rounded-2xl px-4 py-3">
              <HoldingDonut rows={rows} total={market} />
            </div>
            <div className="report-card min-h-0 flex-1 overflow-auto rounded-2xl">
              <table className="w-full min-w-[64rem] border-collapse text-left text-xs">
                <thead className="sticky top-0 z-20 bg-[var(--rd-card)] text-[var(--rd-muted)]">
                  <tr>
                    {["Holding", "Price", "Day P&L", "Total P&L", "Market value", "Position", "Trade", "Technicals"].map((label) => (
                      <th key={label} className="px-3 py-2 font-medium">{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row) => (
                    <tr key={row.symbol} className="border-t border-[var(--rd-line)]">
                      <td className="px-3 py-2">
                        <p className="font-semibold">{row.symbol}</p>
                        <p className="report-num text-xs text-[var(--rd-muted)]">Rs {formatPx(row.avg)}</p>
                        <p className="text-xs text-[var(--rd-muted)]">{row.name}{row.sector ? ` · ${row.sector}` : ""}</p>
                      </td>
                      <td className="report-num px-3 py-2">{row.last == null ? "—" : `Rs ${formatPx(row.last)}`}</td>
                      <td className={`report-num px-3 py-2 ${tone(row.day)}`}>
                        {row.day == null ? "—" : money(row.day, true)}
                        <p className="text-xs">{row.dayPct == null ? "" : pctText(row.dayPct)}</p>
                      </td>
                      <td className={`report-num px-3 py-2 ${tone((row.pnl ?? 0) + row.realized)}`}>
                        {row.pnl == null ? "—" : money(row.pnl + row.realized, true)}
                        <p className="text-xs text-[var(--rd-muted)]">{row.cost > 0 && row.pnl != null ? `${(((row.pnl + row.realized) / row.cost) * 100).toFixed(1)}%` : ""}</p>
                      </td>
                      <td className="report-num px-3 py-2">{row.value == null ? "—" : money(row.value)}</td>
                      <td className="report-num px-3 py-2">
                        {formatInt(row.qty)} × {formatPx(row.avg)}
                        <p className="text-xs text-[var(--rd-muted)]">Cost {money(row.cost)}</p>
                      </td>
                      <td className="px-3 py-2 text-right">
                        <div className="inline-flex gap-2">
                          <button type="button" className="text-xs font-semibold text-up" onClick={() => beginBuy(row.symbol, row.last)}>Buy</button>
                          <button type="button" className="text-xs font-semibold text-down" onClick={() => sellOut(row.symbol, row.qty, row.last)}>Sell</button>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-xs leading-5">
                        {row.scan ? (
                          <button type="button" className="text-left hover:underline" onClick={() => onOpen(row.symbol)}>
                            <Technicals scan={row.scan} />
                          </button>
                        ) : (
                          <span className="text-[var(--rd-muted)]">No scan yet</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      ) : (
        <div className="report-card mx-3 mb-3 min-h-0 flex-1 overflow-auto rounded-2xl sm:mx-4">
          {trades.length === 0 ? (
            <p className="px-4 py-10 text-sm text-[var(--rd-muted)]">No trades yet.</p>
          ) : (
            <table className="w-full min-w-[42rem] border-collapse text-left text-xs">
              <thead className="sticky top-0 z-20 bg-[var(--rd-card)] text-[var(--rd-muted)]">
                <tr>
                  {["Date", "Side", "Symbol", "Shares", "Price", "Amount", ""].map((label) => (
                    <th key={label} className="px-3 py-2 font-medium">{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...trades].sort((a, b) => b.created - a.created).map((trade) => (
                  <tr key={trade.id} className="border-t border-[var(--rd-line)]">
                    <td className="report-num px-3 py-2">{trade.at}</td>
                    <td className={`px-3 py-2 font-semibold capitalize ${trade.side === "buy" ? "text-up" : "text-down"}`}>{trade.side}</td>
                    <td className="px-3 py-2 font-semibold">{trade.symbol}</td>
                    <td className="report-num px-3 py-2">{formatInt(trade.qty)}</td>
                    <td className="report-num px-3 py-2">{formatPx(trade.price)}</td>
                    <td className="report-num px-3 py-2">{money(trade.qty * trade.price)}</td>
                    <td className="px-3 py-2 text-right">
                      <button type="button" className="text-xs font-semibold text-[var(--rd-muted)]" onClick={() => remove(trade.id)}>Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

function Technicals({ scan }: { scan: ScanRow }) {
  const bias = scan.bias === "LONG" ? "text-up" : scan.bias === "SHORT" ? "text-down" : "text-muted";
  const week = scan.weeklyTrend === "up" ? "Week up" : scan.weeklyTrend === "down" ? "Week down" : "Week flat";
  return (
    <div className="min-w-[8.5rem]">
      <p className={`font-semibold ${bias}`}>{scan.bias} · {scan.grade} {scan.score}</p>
      <p className="text-muted">RSI {scan.rsi == null ? "—" : formatR(scan.rsi)} · ADX {scan.adx == null ? "—" : formatR(scan.adx)}</p>
      <p className="text-muted">{week}{scan.rs20 == null ? "" : ` · RS ${scan.rs20 > 0 ? "+" : ""}${formatR(scan.rs20)}%`}</p>
    </div>
  );
}

function HoldingDonut({ rows, total }: { rows: { symbol: string; value: number | null; day: number | null }[]; total: number }) {
  const parts = rows.filter((row) => (row.value ?? 0) > 0);
  if (total <= 0 || parts.length === 0) return null;
  const radius = 54;
  const turn = 2 * Math.PI * radius;
  const gap = parts.length > 1 ? 2 : 0;
  let cursor = 0;
  const slices = parts.map((row) => {
    const frac = (row.value ?? 0) / total;
    const length = Math.max(frac * turn - gap, 0.8);
    const slice = { symbol: row.symbol, frac, day: row.day, dash: `${length} ${turn - length}`, offset: -cursor };
    cursor += frac * turn;
    return slice;
  });
  const color = (day: number | null) => (day == null || day === 0 ? "#8aa0a6" : day > 0 ? "#0d7a4b" : "#c43142");
  return (
    <section className="flex items-center gap-4">
      <svg width="112" height="112" viewBox="0 0 168 168" className="shrink-0" role="img" aria-label="Holdings by market value. Green is up today, red is down.">
        <g transform="rotate(-90 84 84)">
          {slices.map((slice) => (
            <circle key={slice.symbol} cx="84" cy="84" r={radius} fill="none" stroke={color(slice.day)} strokeWidth="22" strokeDasharray={slice.dash} strokeDashoffset={slice.offset} />
          ))}
        </g>
        <text x="84" y="80" textAnchor="middle" fill="currentColor" fontSize="18" fontWeight="650">{parts.length}</text>
        <text x="84" y="100" textAnchor="middle" fill="#5d6d80" fontSize="11">holdings</text>
      </svg>
      <ul className="grid max-h-28 flex-1 grid-cols-2 gap-x-4 gap-y-1 overflow-auto text-xs sm:grid-cols-4 lg:grid-cols-6">
        {slices.map((slice) => (
          <li key={slice.symbol} className="flex items-center gap-2">
            <span className="inline-block size-2.5 shrink-0 rounded-full" style={{ background: color(slice.day) }} />
            <span className="font-semibold">{slice.symbol}</span>
            <span className="font-mono text-xs text-muted">{(slice.frac * 100).toFixed(1)}%</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function liveStamp(at: number | null, open: boolean): string {
  if (at == null) return "Waiting for the market";
  const time = new Date(at).toLocaleTimeString("en-PK", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Karachi" });
  return open ? `Live · ${time}` : `Market closed · ${time}`;
}

function tone(n: number | null): string {
  if (n == null || n === 0) return "";
  return n > 0 ? "text-up" : "text-down";
}

function Stat({ label, value, hint, pnl }: { label: string; value: string; hint?: string; pnl?: number }) {
  return (
    <section className="report-stat rounded-xl px-3 py-2.5">
      <p className="text-xs font-semibold tracking-wide text-[var(--rd-muted)]">{label}</p>
      <p className={`report-num mt-1 text-lg font-medium ${tone(pnl ?? null)}`}>{value}</p>
      {hint ? <p className="text-xs text-[var(--rd-muted)]">{hint}</p> : null}
    </section>
  );
}
