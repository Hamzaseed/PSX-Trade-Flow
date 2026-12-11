import type { Bar } from "./bars.ts";
import type { ForwardBook, ForwardRecord } from "./forward-test.ts";
import { emptyForwardBook } from "./forward-test.ts";
import type { Trade } from "./portfolio.ts";

export type CachedItem = {
  symbol: string;
  name: string;
  sector: string;
  bars: Bar[];
};

export type MissedShare = {
  symbol: string;
  name: string;
  error: string;
};

export type Snapshot = {
  v: 2;
  session: string;
  asOf: string;
  /** Names in the scan queue. Kept so a reload shows the same count as the finished scan. */
  universe?: number;
  /** How many of those names the scan actually read. */
  done?: number;
  /** Names with no daily bars, and the feed error. Not used for scores. */
  misses?: MissedShare[];
  items: CachedItem[];
};

const DB = "psx-swing-scanner";
const STORE = "kv";
const KEY = "snapshot";
const BOOK_KEY = "portfolio";
const FORWARD_KEY = "forward-log";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function readSnapshot(): Promise<Snapshot | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(KEY);
      req.onsuccess = () => {
        const value = req.result as Snapshot | undefined;
        resolve(value && value.v === 2 ? value : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function writeSnapshot(snapshot: Snapshot): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(snapshot, KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export type Book = { id: string; name: string; trades: Trade[] };
export type Library = { active: string; books: Book[] };

function freshLibrary(trades: Trade[] = []): Library {
  return { active: "main", books: [{ id: "main", name: "Portfolio", trades }] };
}

function isTrade(value: unknown): value is Trade {
  if (!value || typeof value !== "object") return false;
  const trade = value as Trade;
  return typeof trade.id === "string" && (trade.side === "buy" || trade.side === "sell") && typeof trade.symbol === "string" && typeof trade.qty === "number" && typeof trade.price === "number";
}

function tradesOf(value: unknown): Trade[] {
  return Array.isArray(value) ? value.filter(isTrade) : [];
}

/** Keeps an older single book and a newer multi-book file. Never invents an empty book over saved trades. */
export function libraryFromStored(value: unknown): { library: Library; upgrade: boolean } {
  const stored = value && typeof value === "object" ? (value as { v?: number; trades?: unknown; active?: unknown; books?: unknown }) : null;
  if (stored?.v === 2 && Array.isArray(stored.books)) {
    const books: Book[] = [];
    for (const item of stored.books) {
      if (!item || typeof item !== "object") continue;
      const book = item as Book;
      if (typeof book.id !== "string" || !book.id) continue;
      const name = typeof book.name === "string" && book.name.trim() ? book.name : "Portfolio";
      books.push({ id: book.id, name, trades: tradesOf(book.trades) });
    }
    if (books.length > 0) {
      const active = typeof stored.active === "string" && books.some((book) => book.id === stored.active) ? stored.active : books[0].id;
      return { library: { active, books }, upgrade: false };
    }
  }
  const legacy = stored?.v === 1 ? tradesOf(stored.trades) : [];
  return { library: freshLibrary(legacy), upgrade: legacy.length > 0 };
}

export async function readLibrary(): Promise<Library> {
  try {
    const db = await openDb();
    const value = await new Promise<unknown>((resolve, reject) => {
      const req = db.transaction(STORE, "readonly").objectStore(STORE).get(BOOK_KEY);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const { library, upgrade } = libraryFromStored(value);
    if (upgrade) await writeLibrary(library);
    return library;
  } catch {
    return freshLibrary();
  }
}

export async function writeLibrary(library: Library): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put({ v: 2, active: library.active, books: library.books }, BOOK_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function isForwardRecord(value: unknown): value is ForwardRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as ForwardRecord;
  const signal = record.signal;
  const outcome = record.outcome;
  if (!signal || typeof signal.symbol !== "string" || typeof signal.date !== "string") return false;
  if (typeof signal.entry !== "number" || typeof signal.stop !== "number" || typeof signal.risk !== "number") return false;
  if (signal.plan != null && signal.plan !== "published" && signal.plan !== "capped" && signal.plan !== "elder") return false;
  if (!outcome) return false;
  return outcome.status === "pending" || outcome.status === "unfilled" || outcome.status === "open" || outcome.status === "closed";
}

function asBook(value: unknown): ForwardBook {
  const stored = value && typeof value === "object" ? (value as { entries?: unknown; missed?: unknown; seenWindow?: unknown }) : null;
  const records = Array.isArray(stored?.entries) ? stored.entries.filter(isForwardRecord) : [];
  const missed = Array.isArray(stored?.missed) ? stored.missed.filter((day): day is string => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)) : [];
  const seenWindow = typeof stored?.seenWindow === "string" ? stored.seenWindow : "";
  return { records, missed, seenWindow };
}

/** Append-only forward book. Same database as the scan cache. Never a server file. */
export async function readForwardBook(): Promise<ForwardBook> {
  try {
    const db = await openDb();
    const value = await new Promise<unknown>((resolve, reject) => {
      const req = db.transaction(STORE, "readonly").objectStore(STORE).get(FORWARD_KEY);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return asBook(value);
  } catch {
    return emptyForwardBook();
  }
}

export async function writeForwardBook(book: ForwardBook): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put({ v: 2, entries: book.records, missed: book.missed, seenWindow: book.seenWindow }, FORWARD_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
