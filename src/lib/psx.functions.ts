import { createServerFn } from "@tanstack/react-start";
import { trimBars, type Bar } from "./bars.ts";
import { adjustBars } from "./adjust.ts";
import { addDays, confirmedSessionDate, karachiClock, marketSessionOpen } from "./time.ts";

export type UniverseItem = {
  symbol: string;
  name: string;
  sector: string;
  price: number;
  avgVolume: number;
  logo: string | null;
};

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** Public PSX daily feed. The exchange portal itself 429s datacenter bursts, and its old EOD route is not reliable. */
const API = "https://psxdata-api.fastapicloud.dev";
const PORTAL = "https://dps.psx.com.pk";

type EodCache = { session: string; raw: Bar[] };
const eodCache = new Map<string, EodCache>();
let universeCache: { at: number; items: UniverseItem[] } | null = null;
let directoryCache: { at: number; map: Map<string, { name: string; sector: string; logo: string }> } | null = null;
let logoHashCache: { at: number; map: Map<string, string> } | null = null;

let nextSlot = 0;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Stay under the feed's 60 requests/minute cap, shared by every in-flight batch. */
async function pace() {
  const now = Date.now();
  const wait = Math.max(0, nextSlot - now);
  nextSlot = Math.max(now, nextSlot) + 1050;
  if (wait > 0) await sleep(wait);
}

/** History calls share a few slots so a full All Share scan does not burst the exchange. */
const HIST_SLOTS = 5;
let histActive = 0;
const histWaiters: Array<() => void> = [];

function acquireHist(): Promise<void> {
  if (histActive < HIST_SLOTS) {
    histActive += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    histWaiters.push(() => {
      histActive += 1;
      resolve();
    });
  });
}

function releaseHist() {
  histActive = Math.max(0, histActive - 1);
  const next = histWaiters.shift();
  if (next) next();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

async function apiJson(path: string, attempts = 2): Promise<unknown> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    await pace();
    try {
      const res = await fetch(API + path, {
        headers: { Accept: "application/json", "User-Agent": UA },
        signal: AbortSignal.timeout(18000),
      });
      if (res.status === 429 || res.status >= 500) {
        await sleep(800 * (attempt + 1));
        continue;
      }
      if (!res.ok) throw new Error(`Market data returned ${res.status}`);
      const json: unknown = await res.json();
      const rec = asRecord(json);
      if (rec && "error" in rec && rec.error) {
        const err = asRecord(rec.error);
        throw new Error(typeof err?.message === "string" ? err.message : "Market data rejected the request");
      }
      return rec && "data" in rec ? rec.data : json;
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (attempt + 1 < attempts && /aborted|timeout|busy|fetch/i.test(message)) {
        await sleep(600 * (attempt + 1));
        continue;
      }
      if (attempt + 1 < attempts) throw err;
      throw err;
    }
  }
  throw new Error("Market data is busy. Press Rescan in a minute.");
}

function safeSymbol(symbol: string): string | null {
  const s = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(s)) return null;
  return s;
}

export function decodeName(raw: string): string {
  return raw
    .replace(/&#(\d+);/g, (_, digits: string) => String.fromCodePoint(Number(digits)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, digits: string) => String.fromCodePoint(Number.parseInt(digits, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

type ShareRow = { symbol: string; name: string; price: number; volume: number };

function cellOrder(cell: string): number {
  const match = /data-order="(-?\d+(?:\.\d+)?)"/.exec(cell);
  return match ? Number(match[1]) : Number.NaN;
}

function cellNumber(cell: string): number {
  const ordered = cellOrder(cell);
  if (Number.isFinite(ordered)) return ordered;
  const text = cell.replace(/<[^>]+>/g, "").replace(/,/g, "").trim();
  const value = Number(text);
  return Number.isFinite(value) ? value : Number.NaN;
}

function parseAllShareBoard(html: string): ShareRow[] {
  const rows: ShareRow[] = [];
  const seen = new Set<string>();
  for (const row of html.split(/<tr[\s>]/i).slice(1)) {
    const cells = [...row.matchAll(/<td\b[^>]*>[\s\S]*?<\/td>/gi)].map((match) => match[0]);
    if (cells.length < 9) continue;
    const blob = `${cells[0] ?? ""}${cells[1] ?? ""}`;
    const link = /href="\/company\/([^"?#]+)"/i.exec(blob);
    if (!link) continue;
    const symbol = safeSymbol(decodeName(link[1]));
    if (!symbol || seen.has(symbol)) continue;
    const titled = /data-title="([^"]*)"/i.exec(blob);
    const plain = (cells[1] ?? cells[0] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const name = decodeName(titled?.[1] || plain || symbol);
    const price = cellNumber(cells[3] ?? "");
    const volume = cellNumber(cells[8] ?? "");
    seen.add(symbol);
    rows.push({
      symbol,
      name: name || symbol,
      price: Number.isFinite(price) && price > 0 ? price : 0,
      volume: Number.isFinite(volume) && volume > 0 ? volume : 0,
    });
  }
  return rows;
}

let allSharePage: { at: number; html: string } | null = null;

async function loadAllShareHtml(): Promise<string> {
  if (allSharePage && Date.now() - allSharePage.at < 10 * 60 * 1000 && allSharePage.html.length > 1000) return allSharePage.html;
  const res = await fetch(PORTAL + "/indices/ALLSHR", {
    headers: { "User-Agent": UA, Accept: "text/html", Referer: PORTAL + "/indices" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) return allSharePage?.html ?? "";
  const html = await res.text();
  if (html.includes("/company/")) allSharePage = { at: Date.now(), html };
  return html;
}

function parseInvestifyDirectory(html: string): Map<string, { name: string; sector: string; logo: string }> {
  const map = new Map<string, { name: string; sector: string; logo: string }>();
  const marker = html.indexOf('sym_list\\":{');
  if (marker < 0) return map;
  const start = html.indexOf("{", marker);
  if (start < 0) return map;
  let depth = 0;
  let end = -1;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return map;
  let parsed: unknown;
  try {
    parsed = JSON.parse(html.slice(start, end + 1).replace(/\\"/g, '"'));
  } catch {
    return map;
  }
  const root = asRecord(parsed);
  if (!root) return map;
  for (const value of Object.values(root)) {
    const rec = asRecord(value);
    if (!rec) continue;
    const symbol = typeof rec.symbol === "string" ? safeSymbol(rec.symbol) : null;
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    const sector = typeof rec.sector === "string" ? rec.sector.trim() : "";
    const logo = typeof rec.logo === "string" ? rec.logo.trim().toLowerCase() : "";
    if (!symbol || !name) continue;
    map.set(symbol, { name, sector, logo });
  }
  return map;
}

async function loadInvestifyDirectory(): Promise<Map<string, { name: string; sector: string; logo: string }>> {
  if (directoryCache && Date.now() - directoryCache.at < 12 * 60 * 60 * 1000) return directoryCache.map;
  try {
    const res = await fetch("https://www.investify.pk/company/OGDC/quote", {
      headers: { "User-Agent": UA, Accept: "text/html" },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return directoryCache?.map ?? new Map();
    const map = parseInvestifyDirectory(await res.text());
    if (map.size > 100) directoryCache = { at: Date.now(), map };
    return map;
  } catch {
    return directoryCache?.map ?? new Map();
  }
}

function weakName(name: string, symbol: string): boolean {
  const text = name.trim();
  return !text || text.toUpperCase() === symbol;
}

function historySymbol(symbol: string): string {
  // The screener marks an ex-dividend print as SYMBOLXD, but the daily series stays on the base symbol.
  if (symbol.endsWith("XD") && symbol.length > 2) return symbol.slice(0, -2);
  return symbol;
}

function toBars(data: unknown, session: string): Bar[] {
  if (!Array.isArray(data)) return [];
  const byTime = new Map<string, Bar>();
  for (const row of data) {
    const rec = asRecord(row);
    if (!rec) continue;
    const time = typeof rec.date === "string" ? rec.date.slice(0, 10) : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(time) || time > session) continue;
    const open = Number(rec.open);
    const high = Number(rec.high);
    const low = Number(rec.low);
    const close = Number(rec.close);
    const volume = Number(rec.volume);
    if (![open, high, low, close].every((n) => Number.isFinite(n) && n > 0)) continue;
    if (high < low) continue;
    byTime.set(time, {
      time,
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume: Number.isFinite(volume) && volume > 0 ? volume : 0,
    });
  }
  const bars = [...byTime.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  return trimBars(bars);
}

async function investifyShareRows(): Promise<ShareRow[]> {
  const res = await fetch("https://www.investify.pk/stocks", {
    headers: { "User-Agent": UA, Accept: "text/html" },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) return [];
  return parseInvestifyBoard(await res.text()).map((quote) => ({
    symbol: quote.symbol,
    name: quote.symbol,
    price: quote.price,
    volume: quote.volume,
  }));
}

async function loadUniverse(): Promise<UniverseItem[]> {
  if (universeCache && Date.now() - universeCache.at < 6 * 60 * 60 * 1000 && "logo" in (universeCache.items[0] ?? {})) return universeCache.items;
  const [html, directory] = await Promise.all([
    loadAllShareHtml().catch(() => ""),
    loadInvestifyDirectory(),
  ]);
  const hashes = logoHashCache?.map ?? new Map<string, string>();
  if (!logoHashCache) void loadLogoHashes();
  const board = parseAllShareBoard(html);
  const listed = board.length >= 50 ? board : await investifyShareRows().catch(() => board);
  const items: UniverseItem[] = [];
  const seen = new Set<string>();
  for (const row of listed) {
    if (seen.has(row.symbol)) continue;
    seen.add(row.symbol);
    const extra = directory.get(row.symbol) || directory.get(historySymbol(row.symbol));
    const base = historySymbol(row.symbol).toLowerCase();
    const logoId = extra?.logo && extra.logo !== "logo_generic" ? extra.logo : `logo_${base}`;
    items.push({
      symbol: row.symbol,
      name: weakName(row.name, row.symbol) ? extra?.name || row.name : row.name,
      sector: extra?.sector || "Unclassified",
      price: row.price,
      avgVolume: row.volume,
      logo: logoUrl(logoId, hashes, undefined),
    });
  }
  if (items.length < 50) throw new Error("Could not read the KSE All Share list");
  items.sort((a, b) => b.avgVolume - a.avgVolume || a.symbol.localeCompare(b.symbol));
  universeCache = { at: Date.now(), items };
  return items;
}

function historyStart(session: string): string {
  return addDays(session, -1400);
}

const PORTAL_MONTH: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

function portalYmd(raw: string): string | null {
  const named = /^([A-Za-z]{3,9})\s+(\d{1,2}),\s*(\d{4})$/.exec(raw.replace(/\u00a0/g, " ").trim());
  if (!named) return null;
  const month = PORTAL_MONTH[named[1].slice(0, 3).toLowerCase()];
  const day = Number(named[2]);
  const year = Number(named[3]);
  if (!month || day < 1 || day > 31 || year < 1990) return null;
  return `${year}-${month}-${String(day).padStart(2, "0")}`;
}

/** Official daily sheet: date, open, high, low, close, volume. Same figures the slow feed scrapes. */
function parsePortalHistory(html: string, session: string): Bar[] {
  const byTime = new Map<string, Bar>();
  for (const row of html.split(/<tr[\s>]/i).slice(1)) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((match) =>
      match[1].replace(/<[^>]+>/g, "").replace(/\u00a0/g, " ").trim(),
    );
    if (cells.length < 6) continue;
    const time = portalYmd(cells[0] ?? "");
    if (!time || time > session) continue;
    const open = Number((cells[1] ?? "").replace(/,/g, ""));
    const high = Number((cells[2] ?? "").replace(/,/g, ""));
    const low = Number((cells[3] ?? "").replace(/,/g, ""));
    const close = Number((cells[4] ?? "").replace(/,/g, ""));
    const volume = Number((cells[5] ?? "").replace(/,/g, ""));
    if (![open, high, low, close].every((n) => Number.isFinite(n) && n > 0)) continue;
    if (high < low) continue;
    byTime.set(time, {
      time,
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume: Number.isFinite(volume) && volume > 0 ? volume : 0,
    });
  }
  return trimBars([...byTime.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0)));
}

let portalCooldown = 0;

async function fetchPortalBars(symbol: string, session: string): Promise<Bar[]> {
  let last: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const wait = portalCooldown - Date.now();
    if (wait > 0) await sleep(wait);
    const key = await sessionKey();
    await acquireHist();
    try {
      const res = await fetch(PORTAL + "/historical", {
        method: "POST",
        headers: {
          "User-Agent": UA,
          Accept: "text/html, */*",
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "X-Requested-With": "XMLHttpRequest",
          Referer: `${PORTAL}/historical`,
          ...(key ? { "X-Req-Id": key } : {}),
        },
        body: new URLSearchParams({ symbol }),
        signal: AbortSignal.timeout(12000),
      });
      if (res.status === 429) {
        portalCooldown = Date.now() + 8000;
        last = new Error("Market data is busy (429).");
      } else if (res.status >= 500) {
        last = new Error(`Market data is busy (${res.status}).`);
      } else if (!res.ok) {
        throw new Error(`Market data returned ${res.status}`);
      } else {
        const html = await res.text();
        const bars = parsePortalHistory(html, session);
        if (bars.length > 0 || html.length < 8000) return bars;
        last = new Error("Market data returned no daily bars.");
      }
    } catch (err) {
      last = err instanceof Error ? err : new Error("fetch failed");
      if (!/aborted|timeout|busy|fetch|no daily|network|reset|socket|terminated|closed/i.test(last.message)) throw last;
    } finally {
      releaseHist();
    }
  }
  throw last ?? new Error("Market data is busy.");
}

async function fetchApiBars(symbol: string, session: string): Promise<Bar[]> {
  const path = `/stocks/${encodeURIComponent(symbol)}/historical?start=${historyStart(session)}`;
  await acquireHist();
  try {
    const res = await fetch(API + path, {
      headers: { Accept: "application/json", "User-Agent": UA },
      signal: AbortSignal.timeout(12000),
    });
    if (res.status === 429 || res.status >= 500) throw new Error(`Market data is busy (${res.status}).`);
    if (!res.ok) throw new Error(`Market data returned ${res.status}`);
    const json: unknown = await res.json();
    const rec = asRecord(json);
    if (rec && "error" in rec && rec.error) {
      const err = asRecord(rec.error);
      throw new Error(typeof err?.message === "string" ? err.message : "Market data rejected the request");
    }
    const bars = toBars(rec && "data" in rec ? rec.data : json, session);
    if (bars.length === 0) throw new Error("Market data returned no daily bars.");
    return bars;
  } finally {
    releaseHist();
  }
}

async function fetchBars(symbol: string, session: string): Promise<Bar[]> {
  try {
    return await fetchPortalBars(symbol, session);
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (message.includes("429")) throw err;
    return fetchApiBars(symbol, session);
  }
}

type CloseBar = { open: number; high: number; low: number; close: number; volume: number };

let closeBoardCache: { at: number; bySymbol: Map<string, CloseBar> } | null = null;
let closeBoardTask: Promise<Map<string, CloseBar>> | null = null;

/** Today's open, high, low and close. The history feed is often a session behind this board. */
async function loadCloseBoard(): Promise<Map<string, CloseBar>> {
  if (closeBoardCache && Date.now() - closeBoardCache.at < 5 * 60_000) return closeBoardCache.bySymbol;
  if (closeBoardTask) return closeBoardTask;
  closeBoardTask = (async () => {
    try {
      const res = await fetch("https://www.investify.pk/stocks", {
        headers: { "User-Agent": UA, Accept: "text/html" },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) throw new Error(`Closing board returned ${res.status}`);
      const parsed = parseInvestifyBoard(await res.text());
      const bySymbol = new Map<string, CloseBar>();
      for (const item of parsed) {
        if (item.open == null || item.high == null || item.low == null) continue;
        if (item.high < item.low) continue;
        bySymbol.set(item.symbol, {
          open: item.open,
          high: Math.max(item.high, item.open, item.price),
          low: Math.min(item.low, item.open, item.price),
          close: item.price,
          volume: item.volume,
        });
      }
      if (bySymbol.size > 50) closeBoardCache = { at: Date.now(), bySymbol };
      return bySymbol;
    } catch {
      return closeBoardCache?.bySymbol ?? new Map();
    } finally {
      closeBoardTask = null;
    }
  })();
  return closeBoardTask;
}

function withSessionClose(bars: Bar[], session: string, quote: CloseBar | undefined): Bar[] {
  if (!quote || session !== karachiClock().ymd) return bars;
  const last = bars[bars.length - 1];
  if (last && last.time >= session) return bars;
  return [...bars, { time: session, open: quote.open, high: quote.high, low: quote.low, close: quote.close, volume: quote.volume }];
}

async function loadEod(symbol: string, session: string): Promise<Bar[]> {
  const hit = eodCache.get(symbol);
  if (hit && hit.session === session) return adjustBars(hit.raw, symbol);
  const primary = historySymbol(symbol);
  let bars: Bar[] = [];
  try {
    bars = await fetchBars(primary, session);
    if (bars.length < 30 && primary !== symbol) {
      const alt = await fetchBars(symbol, session);
      if (alt.length > bars.length) bars = alt;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (!message.includes("404") && !message.toLowerCase().includes("not found")) throw err;
  }
  const board = await loadCloseBoard();
  bars = withSessionClose(bars, session, board.get(primary) ?? board.get(symbol));
  if (bars.length > 0) eodCache.set(symbol, { session, raw: bars });
  return adjustBars(bars, symbol);
}

let benchmarkCache: { session: string; bars: Bar[] } | null = null;
let kmiCache: { at: number; symbols: string[] } | null = null;

async function loadKmi(): Promise<string[]> {
  if (kmiCache && Date.now() - kmiCache.at < 12 * 60 * 60 * 1000 && kmiCache.symbols.length > 50) return kmiCache.symbols;
  try {
    const data = await apiJson("/indices/KMIALLSHR", 1);
    const rows = asRecord(data)?.data;
    if (!Array.isArray(rows)) return kmiCache?.symbols ?? [];
    const symbols = new Set<string>();
    for (const row of rows) {
      const rec = asRecord(row);
      const symbol = rec && typeof rec.symbol === "string" ? safeSymbol(rec.symbol) : null;
      if (!symbol) continue;
      symbols.add(symbol);
      if (symbol.endsWith("XD") && symbol.length > 2) symbols.add(symbol.slice(0, -2));
    }
    const list = [...symbols];
    if (list.length > 50) kmiCache = { at: Date.now(), symbols: list };
    return list;
  } catch {
    return kmiCache?.symbols ?? [];
  }
}

async function loadBenchmark(session: string): Promise<Bar[]> {
  if (benchmarkCache?.session === session && benchmarkCache.bars.length > 100) return benchmarkCache.bars;
  try {
    const bars = await fetchBars("KSE100", session);
    if (bars.length > 100) benchmarkCache = { session, bars };
    return bars;
  } catch {
    return benchmarkCache?.bars ?? [];
  }
}

export const getUniverse = createServerFn({ method: "GET" }).handler(async () => {
  const session = confirmedSessionDate();
  const items = await loadUniverse();
  const extra = await Promise.race([
    Promise.all([loadBenchmark(session), loadKmi()]),
    sleep(12000).then(() => [[] as Bar[], [] as string[]] as const),
  ]);
  const [benchmark, kmi] = extra;
  return { session, count: items.length, items, benchmark, kmi };
});

export const getBenchmark = createServerFn({ method: "GET" }).handler(async () => {
  const session = confirmedSessionDate();
  const [bars, kmi] = await Promise.all([loadBenchmark(session), loadKmi()]);
  return { session, bars, kmi };
});

export type IndexQuote = {
  symbol: string;
  label: string;
  value: number;
  change: number;
  changePct: number;
  high: number | null;
  low: number | null;
  volume: number | null;
};

const INDEX_WANT: { symbol: string; label: string }[] = [
  { symbol: "KSE100", label: "KSE-100" },
  { symbol: "KSE30", label: "KSE-30" },
  { symbol: "KMI30", label: "KMI-30" },
  { symbol: "KSEALL", label: "All shares" },
];

let indexTapeCache: { at: number; items: IndexQuote[] } | null = null;

function parseIndexTape(html: string): IndexQuote[] {
  const found = new Map<string, IndexQuote>();
  const re =
    /<h3>\s*([A-Z0-9]+)\s*<\/h3>\s*<h4>\s*([0-9,.]+)\s*<\/h4>[\s\S]{0,500}?<h5[^>]*>\s*([^<]*?)\s*<\/h5>\s*<h6[^>]*>\s*([^<]*?)\s*<\/h6>/g;
  for (const match of html.matchAll(re)) {
    const symbol = match[1];
    const value = Number(match[2].replace(/,/g, ""));
    const change = Number(match[3].replace(/[^0-9.+-]/g, ""));
    const changePct = Number(match[4].replace(/[^0-9.+-]/g, ""));
    if (!symbol || !Number.isFinite(value)) continue;
    found.set(symbol, {
      symbol,
      label: symbol,
      value,
      change: Number.isFinite(change) ? change : 0,
      changePct: Number.isFinite(changePct) ? changePct : 0,
      high: null,
      low: null,
      volume: null,
    });
  }
  return INDEX_WANT.flatMap((item) => {
    const row = found.get(item.symbol);
    return row ? [{ ...row, label: item.label }] : [];
  });
}

function kse100DayRange(html: string): { high: number; low: number } | null {
  const marker = html.indexOf('\\"ind\\":\\"KSE100\\"');
  const plain = html.indexOf('"ind":"KSE100"');
  const at = marker >= 0 ? marker : plain;
  if (at < 0) return null;
  const window = html.slice(at, at + 360).replace(/\\"/g, '"');
  const high = Number(window.match(/"h":([0-9.]+)/)?.[1]);
  const low = Number(window.match(/"l":([0-9.]+)/)?.[1]);
  if (!Number.isFinite(high) || !Number.isFinite(low) || high <= 0 || low <= 0) return null;
  return { high, low };
}

function parseInvestifyIndices(html: string): IndexQuote[] {
  const marker = html.indexOf('\\"ind\\":\\"KSE100\\"');
  const plain = html.indexOf('"ind":"KSE100"');
  const at = marker >= 0 ? marker : plain;
  if (at < 0) return [];
  const start = html.lastIndexOf("[", at);
  if (start < 0) return [];
  const slice = html.slice(start, start + 30_000).replace(/\\"/g, '"');
  let depth = 0;
  let end = -1;
  for (let i = 0; i < slice.length; i++) {
    const ch = slice[i];
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end < 0) return [];
  let rows: unknown;
  try {
    rows = JSON.parse(slice.slice(0, end));
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const by = new Map<string, IndexQuote>();
  for (const row of rows) {
    const rec = asRecord(row);
    if (!rec || typeof rec.ind !== "string") continue;
    const close = Number(rec.c);
    const change = Number(rec.ch);
    const prev = Number(rec.ldci);
    const high = Number(rec.h);
    const low = Number(rec.l);
    const volume = Number(rec.v);
    if (!Number.isFinite(close) || close <= 0) continue;
    const changePct = Number.isFinite(prev) && prev !== 0 && Number.isFinite(change) ? (change / prev) * 100 : 0;
    by.set(rec.ind, {
      symbol: rec.ind,
      label: rec.ind,
      value: close,
      change: Number.isFinite(change) ? change : 0,
      changePct,
      high: Number.isFinite(high) && high > 0 ? high : null,
      low: Number.isFinite(low) && low > 0 ? low : null,
      volume: Number.isFinite(volume) && volume > 0 ? volume : null,
    });
  }
  return INDEX_WANT.flatMap((item) => {
    const row = by.get(item.symbol);
    return row ? [{ ...row, label: item.label }] : [];
  });
}

export const getIndexTape = createServerFn({ method: "GET" }).handler(async () => {
  const sessionOpen = marketSessionOpen();
  if (indexTapeCache && Date.now() - indexTapeCache.at < 45_000 && indexTapeCache.items.length > 0) {
    return { sessionOpen, items: indexTapeCache.items };
  }
  try {
    const board = await fetch("https://www.investify.pk/", {
      headers: { "User-Agent": UA, Accept: "text/html" },
      signal: AbortSignal.timeout(20_000),
    });
    let items: IndexQuote[] = [];
    if (board.ok) items = parseInvestifyIndices(await board.text());
    if (items.length === 0) {
      const summary = await fetch("https://www.psx.com.pk/market-summary/", {
        headers: { "User-Agent": UA, Accept: "text/html" },
        signal: AbortSignal.timeout(12_000),
      });
      if (summary.ok) items = parseIndexTape(await summary.text());
    }
    if (items.length > 0) indexTapeCache = { at: Date.now(), items };
    return { sessionOpen, items: items.length > 0 ? items : (indexTapeCache?.items ?? []) };
  } catch {
    return { sessionOpen, items: indexTapeCache?.items ?? [] };
  }
});

export type PointRow = { symbol: string; points: number; sector: string };

let pointCache: { at: number; items: PointRow[] } | null = null;

function parseKse100Points(html: string): PointRow[] {
  const sectorOf = new Map<string, string>();
  for (const item of universeCache?.items ?? []) sectorOf.set(item.symbol, item.sector);
  for (const [symbol, extra] of directoryCache?.map ?? []) {
    if (extra.sector && !sectorOf.has(symbol)) sectorOf.set(symbol, extra.sector);
  }
  const items: PointRow[] = [];
  for (const row of html.split("<tr>")) {
    if (!row.includes("tbl__symbol")) continue;
    const named = row.match(/<strong>([A-Z0-9.-]+)<\/strong>/);
    const orders = [...row.matchAll(/data-order="([^"]*)"/g)].map((match) => match[1]);
    const symbol = named ? safeSymbol(named[1]) : null;
    const points = Number(orders[5]);
    if (!symbol || !Number.isFinite(points) || points === 0) continue;
    items.push({ symbol, points, sector: sectorOf.get(symbol) || "Other" });
  }
  items.sort((a, b) => Math.abs(b.points) - Math.abs(a.points));
  return items;
}

export const getPointBoard = createServerFn({ method: "GET" }).handler(async () => {
  if (pointCache && Date.now() - pointCache.at < 45_000 && pointCache.items.length > 0) {
    return { items: pointCache.items };
  }
  try {
    const res = await fetch("https://dps.psx.com.pk/indices/KSE100", {
      headers: { "User-Agent": UA, Accept: "text/html" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`Contributors did not load (${res.status}).`);
    const items = parseKse100Points(await res.text());
    if (items.length === 0) throw new Error("Contributors were not on the page.");
    pointCache = { at: Date.now(), items };
    void loadInvestifyDirectory();
    return { items };
  } catch (err) {
    if (pointCache && pointCache.items.length > 0) return { items: pointCache.items };
    throw err instanceof Error ? err : new Error("Contributors did not load.");
  }
});

let liveCache: { at: number; items: LiveQuote[] } | null = null;

export type LiveQuote = {
  symbol: string;
  name: string;
  sector: string;
  price: number;
  open: number | null;
  previous: number;
  high: number | null;
  low: number | null;
  change: number;
  changePct: number;
  volume: number;
  logo: string | null;
};

function parseInvestifyBoard(html: string): Omit<LiveQuote, "name" | "sector" | "logo">[] {
  const marker = html.indexOf('\\"stocks\\":');
  const plain = html.indexOf('"stocks":');
  const at = marker >= 0 ? marker : plain;
  if (at < 0) return [];
  const window = html.slice(at, at + 500_000).replace(/\\"/g, '"');
  const start = window.indexOf("[");
  if (start < 0) return [];
  let depth = 0;
  let end = -1;
  for (let i = start; i < window.length; i++) {
    const ch = window[i];
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end < 0) return [];
  let rows: unknown;
  try {
    rows = JSON.parse(window.slice(start, end));
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const items: Omit<LiveQuote, "name" | "sector" | "logo">[] = [];
  for (const row of rows) {
    const rec = asRecord(row);
    if (!rec) continue;
    const symbol = typeof rec.sym === "string" ? safeSymbol(rec.sym) : null;
    const price = Number(rec.c);
    const open = Number(rec.o);
    const previous = Number(rec.ldcp);
    const high = Number(rec.h);
    const low = Number(rec.l);
    const change = Number(rec.ch);
    const volume = Number(rec.v);
    if (!symbol || !Number.isFinite(price) || price <= 0) continue;
    const changePct = Number.isFinite(previous) && previous !== 0 && Number.isFinite(change) ? (change / previous) * 100 : 0;
    items.push({
      symbol,
      price,
      open: Number.isFinite(open) && open > 0 ? open : null,
      previous: Number.isFinite(previous) && previous > 0 ? previous : 0,
      high: Number.isFinite(high) && high > 0 ? high : null,
      low: Number.isFinite(low) && low > 0 ? low : null,
      change: Number.isFinite(change) ? change : 0,
      changePct,
      volume: Number.isFinite(volume) && volume > 0 ? volume : 0,
    });
  }
  items.sort((a, b) => b.volume - a.volume || a.symbol.localeCompare(b.symbol));
  return items;
}

function parseLogoHashes(js: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /(logo_[a-z0-9_]+):\["[0-9a-f]+","([0-9a-f]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(js))) {
    if (match[1] === "logo_generic") continue;
    map.set(match[1], match[2]);
  }
  return map;
}

async function loadLogoHashes(): Promise<Map<string, string>> {
  if (logoHashCache && Date.now() - logoHashCache.at < 12 * 60 * 60 * 1000 && logoHashCache.map.size > 100) return logoHashCache.map;
  try {
    const page = await fetch("https://www.investify.pk/company/OGDC/quote", {
      headers: { "User-Agent": UA, Accept: "text/html" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!page.ok) return logoHashCache?.map ?? new Map();
    const html = await page.text();
    const chunks = [...new Set([...html.matchAll(/\/_next\/static\/chunks\/[A-Za-z0-9_.-]+\.js/g)].map((item) => item[0]))];
    const bodies = await Promise.all(
      chunks.map(async (path) => {
        try {
          const res = await fetch(`https://www.investify.pk${path}`, {
            headers: { "User-Agent": UA, Accept: "*/*" },
            signal: AbortSignal.timeout(20_000),
          });
          if (!res.ok) return "";
          const js = await res.text();
          return js.includes("logo_ogdc:") ? js : "";
        } catch {
          return "";
        }
      }),
    );
    const map = parseLogoHashes(bodies.find((js) => js.length > 0) ?? "");
    if (map.size > 100) logoHashCache = { at: Date.now(), map };
    return logoHashCache?.map ?? map;
  } catch {
    return logoHashCache?.map ?? new Map();
  }
}

function logoUrl(id: string, hashes: Map<string, string>, fallback: string | undefined): string | null {
  const key = id && id !== "logo_generic" ? id : "";
  const hash = key ? hashes.get(key) : undefined;
  if (hash) return `https://www.investify.pk/images/stock-logos/a/s/${hash}.webp`;
  return fallback ?? null;
}

function parseInvestifyLogos(html: string): Map<string, string> {
  const logos = new Map<string, string>();
  const re = /alt="([A-Z0-9.-]+) stock logo"[^>]*src="(\/images\/stock-logos\/[^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const symbol = safeSymbol(match[1]);
    if (!symbol || logos.has(symbol)) continue;
    logos.set(symbol, `https://www.investify.pk${match[2]}`);
  }
  return logos;
}

let liveRefresh: Promise<LiveQuote[] | null> | null = null;

async function refreshLiveBoard(): Promise<LiveQuote[] | null> {
  try {
    const res = await fetch("https://www.investify.pk/stocks", {
      headers: { "User-Agent": UA, Accept: "text/html" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`Live prices did not load (${res.status}).`);
    const html = await res.text();
    const parsed = parseInvestifyBoard(html);
    if (parsed.length === 0) throw new Error("Live prices were not on the page.");
    const logos = parseInvestifyLogos(html);
    const directory = await loadInvestifyDirectory();
    const hashes = await loadLogoHashes();
    const known = new Map((universeCache?.items ?? []).map((item) => [item.symbol, item]));
    const items: LiveQuote[] = parsed.map((item) => {
      const meta = known.get(item.symbol);
      const extra = directory.get(item.symbol);
      const name = meta?.name && meta.name.toUpperCase() !== item.symbol ? meta.name : extra?.name || item.symbol;
      const base = historySymbol(item.symbol).toLowerCase();
      const logoId = extra?.logo && extra.logo !== "logo_generic" ? extra.logo : `logo_${base}`;
      return {
        ...item,
        name,
        sector: meta?.sector || extra?.sector || "",
        logo: logoUrl(logoId, hashes, logos.get(item.symbol) ?? logos.get(base.toUpperCase())),
      };
    });
    liveCache = { at: Date.now(), items };
    return items;
  } catch {
    return liveCache?.items ?? null;
  }
}

export const getLiveBoard = createServerFn({ method: "GET" }).handler(async () => {
  const sessionOpen = marketSessionOpen();
  const cached = liveCache && liveCache.items.length > 0 ? liveCache : null;
  const fresh = cached != null && Date.now() - cached.at < 20_000;
  if (!fresh) {
    const pending = liveRefresh ?? refreshLiveBoard();
    liveRefresh = pending.finally(() => {
      liveRefresh = null;
    });
    if (!cached) {
      const items = await pending;
      if (!items || items.length === 0) throw new Error("Live prices did not load.");
      return { sessionOpen, at: liveCache?.at ?? Date.now(), items };
    }
  }
  return { sessionOpen, at: cached!.at, items: cached!.items };
});

if (typeof window === "undefined") {
  void refreshLiveBoard();
}

export type SymbolFacts = {
  symbol: string;
  price: number | null;
  pe: number | null;
  dividendYield: number | null;
  avgVolume30: number | null;
  change1y: number | null;
  marketCap: number | null;
  freeFloat: number | null;
};

const factsCache = new Map<string, { at: number; facts: SymbolFacts }>();

function optionalNumber(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export const getSymbolFacts = createServerFn({ method: "POST" })
  .validator((data: { symbol: string }) => {
    const symbol = data && typeof data.symbol === "string" ? safeSymbol(data.symbol) : null;
    if (!symbol) throw new Error("symbol required");
    return { symbol };
  })
  .handler(async ({ data }) => {
    const hit = factsCache.get(data.symbol);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.facts;
    const row = asRecord(await apiJson(`/stocks/${encodeURIComponent(data.symbol)}/quote`));
    const facts: SymbolFacts = {
      symbol: data.symbol,
      price: optionalNumber(row?.price),
      pe: optionalNumber(row?.pe_ratio),
      dividendYield: optionalNumber(row?.dividend_yield),
      avgVolume30: optionalNumber(row?.volume_avg_30d),
      change1y: optionalNumber(row?.change_1y_pct),
      marketCap: optionalNumber(row?.market_cap),
      freeFloat: optionalNumber(row?.free_float),
    };
    factsCache.set(data.symbol, { at: Date.now(), facts });
    return facts;
  });

export type BookQuote = {
  symbol: string;
  bid: number | null;
  bidQty: number | null;
  ask: number | null;
  askQty: number | null;
  weekHigh: number | null;
  weekLow: number | null;
  freeFloat: number | null;
  shares: number | null;
  spread: number | null;
  last: number | null;
  dayLow: number | null;
  dayHigh: number | null;
  lowerLock: number | null;
  upperLock: number | null;
};

const bookCache = new Map<string, { at: number; quote: BookQuote }>();

function bookNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw.replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
}

function investifyBook(html: string, label: string): number | null {
  const match = new RegExp(`>${label}</p>\\s*<p[^>]*>([^<]+)`).exec(html);
  return bookNumber(match?.[1]);
}

function embeddedBook(html: string, symbol: string) {
  const window = html.replace(/\\"/g, '"');
  const at = window.indexOf(`"sym":"${symbol}"`);
  if (at < 0) return null;
  const slice = window.slice(at, at + 700);
  const num = (key: string) => {
    const match = new RegExp(`"${key}":(-?[\\d.]+)`).exec(slice);
    if (!match) return null;
    const n = Number(match[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  return {
    ask: num("askp"),
    askQty: num("askv"),
    bid: num("bidp"),
    bidQty: num("bidv"),
    weekHigh: num("h52"),
    weekLow: num("l52"),
    upperLock: num("uc"),
    lowerLock: num("lc"),
  };
}

async function loadBook(symbol: string): Promise<BookQuote> {
  const hit = bookCache.get(symbol);
  if (hit && Date.now() - hit.at < 4_000) return hit.quote;
  const empty: BookQuote = {
    symbol,
    bid: null,
    bidQty: null,
    ask: null,
    askQty: null,
    weekHigh: null,
    weekLow: null,
    freeFloat: null,
    shares: null,
    spread: null,
    last: null,
    dayLow: null,
    dayHigh: null,
    lowerLock: null,
    upperLock: null,
  };
  try {
    const res = await fetch(`https://www.investify.pk/company/${encodeURIComponent(symbol)}/quote`, {
      headers: { "User-Agent": UA, Accept: "text/html" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return empty;
    const html = await res.text();
    const embedded = embeddedBook(html, symbol);
    const quote: BookQuote = {
      symbol,
      bid: embedded?.bid ?? investifyBook(html, "Bid Price"),
      bidQty: embedded?.bidQty ?? investifyBook(html, "Bid Volume"),
      ask: embedded?.ask ?? investifyBook(html, "Ask Price"),
      askQty: embedded?.askQty ?? investifyBook(html, "Ask Volume"),
      weekHigh: embedded?.weekHigh ?? investifyBook(html, "52 Week High"),
      weekLow: embedded?.weekLow ?? investifyBook(html, "52 Week Low"),
      freeFloat: investifyBook(html, "Free Float"),
      shares: investifyBook(html, "Shares"),
      spread: investifyBook(html, "Spread"),
      last: investifyBook(html, "Last Price"),
      dayLow: investifyBook(html, "Day Low"),
      dayHigh: investifyBook(html, "Day High"),
      lowerLock: embedded?.lowerLock ?? investifyBook(html, "Lower Lock"),
      upperLock: embedded?.upperLock ?? investifyBook(html, "Upper Lock"),
    };
    if (quote.bid != null || quote.ask != null || quote.weekHigh != null || quote.upperLock != null) bookCache.set(symbol, { at: Date.now(), quote });
    return quote;
  } catch {
    return empty;
  }
}

/** Best bid and ask from the public quote page. A handful of names only. */
export const getBookQuotes = createServerFn({ method: "POST" })
  .validator((data: { symbols: string[] }) => {
    if (!data || !Array.isArray(data.symbols)) throw new Error("symbols required");
    const symbols = [
      ...new Set(
        data.symbols
          .map((symbol) => (typeof symbol === "string" ? safeSymbol(symbol) : null))
          .filter((symbol): symbol is string => Boolean(symbol)),
      ),
    ].slice(0, 6);
    return { symbols };
  })
  .handler(async ({ data }) => {
    const quotes: BookQuote[] = [];
    for (const symbol of data.symbols) quotes.push(await loadBook(symbol));
    return { quotes };
  });

export type PricePoint = { date: string; close: number; volume: number };

export type PriceHistory = {
  symbol: string;
  from: string;
  to: string;
  points: PricePoint[];
};

const historyCache = new Map<string, { at: number; history: PriceHistory }>();

/** Daily closes from the first saved session. Sarmaaya keeps the long line; the PSX feed stops near ten years. */
export const getPriceHistory = createServerFn({ method: "POST" })
  .validator((data: { symbol: string }) => {
    const symbol = data && typeof data.symbol === "string" ? safeSymbol(data.symbol) : null;
    if (!symbol) throw new Error("symbol required");
    return { symbol };
  })
  .handler(async ({ data }) => {
    const hit = historyCache.get(data.symbol);
    if (hit && Date.now() - hit.at < 6 * 60 * 60_000) return hit.history;
    const res = await fetch(`https://beta-restapi.sarmaaya.pk/api/stocks/price-history/${encodeURIComponent(data.symbol)}?days=infinity`, {
      headers: {
        Accept: "application/json",
        "User-Agent": UA,
        Origin: "https://sarmaaya.pk",
        Referer: "https://sarmaaya.pk/",
      },
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) throw new Error("Price history did not load.");
    const json: unknown = await res.json();
    const root = asRecord(json);
    const rows = root && Array.isArray(root.response) ? root.response : [];
    const byDate = new Map<string, PricePoint>();
    for (const row of rows) {
      const rec = asRecord(row);
      if (!rec) continue;
      const date = typeof rec.date === "string" ? rec.date.slice(0, 10) : "";
      const close = Number(rec.price);
      const volume = Number(rec.volume);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(close)) continue;
      byDate.set(date, { date, close, volume: Number.isFinite(volume) ? volume : 0 });
    }
    const points = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    if (points.length < 2) throw new Error("No saved price history for this symbol.");
    const history: PriceHistory = {
      symbol: data.symbol,
      from: points[0].date,
      to: points[points.length - 1].date,
      points,
    };
    historyCache.set(data.symbol, { at: Date.now(), history });
    return history;
  });

export type SessionPrint = { time: string; price: number; volume: number };

const sessionCache = new Map<string, { at: number; prints: SessionPrint[] }>();
let sessionToken: { at: number; token: string } | null = null;
let sessionTokenTask: Promise<string> | null = null;

async function sessionKey(): Promise<string> {
  if (sessionToken && Date.now() - sessionToken.at < 3 * 60_000 && sessionToken.token) return sessionToken.token;
  if (sessionTokenTask) return sessionTokenTask;
  sessionTokenTask = (async () => {
    try {
      const res = await fetch(PORTAL + "/", {
        headers: { "User-Agent": UA, Accept: "text/html" },
        signal: AbortSignal.timeout(12000),
      });
      const html = await res.text();
      const token = /"_k":"([^"]+)"/.exec(html)?.[1] ?? "";
      if (token) sessionToken = { at: Date.now(), token };
      return token;
    } finally {
      sessionTokenTask = null;
    }
  })();
  return sessionTokenTask;
}

function sessionPrints(data: unknown): SessionPrint[] {
  const root = asRecord(data);
  const rows = Array.isArray(data) ? data : Array.isArray(root?.data) ? root.data : [];
  const parsed: { at: number; price: number; volume: number }[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 2) continue;
    let at = Number(row[0]);
    const price = Number(row[1]);
    const volume = Number(row[2] ?? 0);
    if (!Number.isFinite(at) || !Number.isFinite(price)) continue;
    if (at > 1e12) at = Math.floor(at / 1000);
    parsed.push({ at, price, volume: Number.isFinite(volume) ? volume : 0 });
  }
  parsed.sort((a, b) => a.at - b.at);
  const rising = parsed.length > 5 && parsed.every((row, index) => index === 0 || row.volume >= parsed[index - 1].volume);
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return parsed.map((row, index) => ({
    time: clock.format(new Date(row.at * 1000)),
    price: row.price,
    volume: rising ? Math.max(0, row.volume - (parsed[index - 1]?.volume ?? row.volume)) : row.volume,
  }));
}

/** Today's traded prices. PSX publishes the session tape, not a stored history. */
export const getSessionChart = createServerFn({ method: "POST" })
  .validator((data: { symbol: string }) => {
    const symbol = data && typeof data.symbol === "string" ? safeSymbol(data.symbol) : null;
    if (!symbol) throw new Error("symbol required");
    return { symbol };
  })
  .handler(async ({ data }) => {
    const hit = sessionCache.get(data.symbol);
    if (hit && Date.now() - hit.at < 45_000) return { symbol: data.symbol, prints: hit.prints };
    const token = await sessionKey();
    const res = await fetch(`${PORTAL}/timeseries/int/${encodeURIComponent(data.symbol)}`, {
      headers: {
        "User-Agent": UA,
        Accept: "application/json, text/javascript, */*; q=0.01",
        Referer: `${PORTAL}/company/${encodeURIComponent(data.symbol)}`,
        "X-Requested-With": "XMLHttpRequest",
        ...(token ? { "X-Req-Id": token } : {}),
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error("Today's prices did not load.");
    const prints = sessionPrints(await res.json());
    if (prints.length < 2) throw new Error("Today's tape has not started.");
    sessionCache.set(data.symbol, { at: Date.now(), prints });
    return { symbol: data.symbol, prints };
  });

export const getEodBatch = createServerFn({ method: "POST" })
  .validator((data: { symbols: string[] }) => {
    if (!data || !Array.isArray(data.symbols)) throw new Error("symbols required");
    const symbols = data.symbols
      .map((s) => (typeof s === "string" ? safeSymbol(s) : null))
      .filter((s): s is string => Boolean(s))
      .slice(0, 8);
    return { symbols };
  })
  .handler(async ({ data }) => {
    const session = confirmedSessionDate();
    const quotes = await Promise.all(
      data.symbols.map(async (symbol) => {
        try {
          const bars = await loadEod(symbol, session);
          return { symbol, bars, error: null as string | null };
        } catch (err) {
          const message = err instanceof Error ? err.message : "fetch failed";
          return { symbol, bars: [] as Bar[], error: message };
        }
      }),
    );
    return { session, quotes };
  });

export type AlertKind = "material" | "disclosure" | "results" | "other";

export type PsxAlert = {
  date: string;
  time: string;
  symbol: string;
  name: string;
  title: string;
  kind: AlertKind;
  pdf: string | null;
  image: string | null;
};

let portalKey: { at: number; key: string } | null = null;
let alertCache: { at: number; items: PsxAlert[] } | null = null;

function decodeAlert(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/&#39;|'/g, "'")
    .replace(/"/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

const ALERT_MONTH: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/** Alerts older than this many Karachi dates are not shown. Today counts as day 1. */
export const ALERT_WINDOW_DAYS = 5;

export function alertDateYmd(raw: string): string | null {
  const text = raw.trim();
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(text);
  if (iso) return iso[1];
  const named = /^([A-Za-z]{3,9})\s+(\d{1,2}),\s*(\d{4})$/.exec(text);
  if (!named) return null;
  const month = ALERT_MONTH[named[1].slice(0, 3).toLowerCase()];
  const day = Number(named[2]);
  const year = Number(named[3]);
  if (!month || day < 1 || day > 31 || year < 1990) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function alertIsRecent(date: string, days = ALERT_WINDOW_DAYS, now = new Date()): boolean {
  const ymd = alertDateYmd(date);
  if (!ymd) return true;
  return ymd >= addDays(karachiClock(now).ymd, -(days - 1));
}

function alertKind(title: string): AlertKind {
  const text = title.toLowerCase();
  if (/material information|price sensitive information|unusual movement/.test(text)) return "material";
  if (/financial results|un-audited|unaudited|quarterly accounts|annual accounts|half yearly accounts|accounts for the/.test(text)) return "results";
  if (/disclosure|discloser|take[\s-]?over|substantial shareholder|interest by a director/.test(text)) return "disclosure";
  return "other";
}

function parseAlerts(html: string): PsxAlert[] {
  const items: PsxAlert[] = [];
  for (const row of html.split(/<tr>/i).slice(1)) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((match) => match[1]);
    if (cells.length < 5) continue;
    const title = decodeAlert(cells[4]);
    if (!title) continue;
    const pdf = /href="(\/download\/document\/[^"]+)"/i.exec(cells[5] ?? "");
    const image = /data-images="([^"]+)"/i.exec(cells[5] ?? "");
    items.push({
      date: decodeAlert(cells[0]),
      time: decodeAlert(cells[1]),
      symbol: decodeAlert(cells[2]),
      name: decodeAlert(cells[3]),
      title,
      kind: alertKind(title),
      pdf: pdf ? `https://dps.psx.com.pk${pdf[1]}` : null,
      image: image ? `https://dps.psx.com.pk/download/image/${image[1]}` : null,
    });
  }
  return items;
}

async function portalRequestKey(): Promise<string> {
  if (portalKey && Date.now() - portalKey.at < 10 * 60_000) return portalKey.key;
  await pace();
  const res = await fetch(PORTAL + "/announcements/companies", {
    headers: { "User-Agent": UA, Accept: "text/html" },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`PSX announcements page returned ${res.status}`);
  const html = await res.text();
  const key = /"_k":"([^"]+)"/.exec(html)?.[1];
  if (!key) throw new Error("PSX did not provide a live session key.");
  portalKey = { at: Date.now(), key };
  return key;
}

async function pullAlerts(key: string): Promise<PsxAlert[]> {
  await pace();
  const body = new URLSearchParams({
    type: "C",
    symbol: "",
    query: "",
    count: "40",
    offset: "0",
    date_from: "",
    date_to: "",
    page: "annc",
  });
  const res = await fetch(PORTAL + "/announcements", {
    method: "POST",
    headers: {
      "User-Agent": UA,
      Accept: "text/html, */*; q=0.01",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      "X-Req-Id": key,
      Referer: PORTAL + "/announcements/companies",
      Origin: PORTAL,
    },
    body,
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 403) {
    portalKey = null;
    throw new Error("PSX rejected the alerts request.");
  }
  if (!res.ok) throw new Error(`PSX announcements returned ${res.status}`);
  return parseAlerts(await res.text());
}

export const getPsxAlerts = createServerFn({ method: "GET" }).handler(async () => {
  if (alertCache && Date.now() - alertCache.at < 45_000) return { at: alertCache.at, items: alertCache.items };
  const key = await portalRequestKey();
  let items: PsxAlert[];
  try {
    items = await pullAlerts(key);
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (!message.includes("rejected")) throw err;
    items = await pullAlerts(await portalRequestKey());
  }
  if (items.length === 0) throw new Error("PSX returned no announcements.");
  items = items.filter((item) => alertIsRecent(item.date));
  alertCache = { at: Date.now(), items };
  return { at: alertCache.at, items };
});

