import { createServerFn } from "@tanstack/react-start";
import {
  annualEps,
  parseInvestifyFundamentals,
  parsePsxCompany,
  profileFromKhi,
  type FundamentalBoard,
  type KhiInfo,
} from "./fundamental-board.ts";
import { parseRates, parseStatements, type RateSnapshot, type StatementPack } from "./statements.ts";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const API = "https://psxdata-api.fastapicloud.dev";
const PAGE = "https://psxterminal.com";
const INVESTIFY = "https://www.investify.pk";
const KHI = "https://www.khistocks.com";
const PSX = "https://dps.psx.com.pk";

export type FundamentalsPayload = {
  pack: StatementPack;
  price: number | null;
  rates: RateSnapshot;
};

type CacheHit = { at: number; payload: FundamentalsPayload };
const cache = new Map<string, CacheHit>();
let ratesCache: { at: number; rates: RateSnapshot } | null = null;

function safeSymbol(symbol: string): string | null {
  const s = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(s)) return null;
  return s;
}

async function readHtml(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html" },
    signal: AbortSignal.timeout(20_000),
    redirect: "follow",
  });
  if (res.status === 404) throw new Error("missing");
  if (!res.ok) throw new Error(`The source returned ${res.status}. Try again in a minute.`);
  return res.text();
}

async function livePrice(symbol: string): Promise<number | null> {
  try {
    const res = await fetch(`${API}/stocks/${encodeURIComponent(symbol)}/quote`, {
      headers: { Accept: "application/json", "User-Agent": UA },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const json: unknown = await res.json();
    const rec = json && typeof json === "object" ? (json as { data?: unknown; price?: unknown }) : null;
    const row = rec && rec.data && typeof rec.data === "object" ? (rec.data as { price?: unknown }) : rec;
    const price = Number(row && "price" in row ? row.price : NaN);
    return Number.isFinite(price) && price > 0 ? price : null;
  } catch {
    return null;
  }
}

async function loadRates(): Promise<RateSnapshot> {
  if (ratesCache && Date.now() - ratesCache.at < 6 * 60 * 60 * 1000) return ratesCache.rates;
  try {
    const rates = parseRates(await readHtml(`${PAGE}/interest-rates`));
    if (rates.yield10y != null) ratesCache = { at: Date.now(), rates };
    return rates;
  } catch {
    return ratesCache?.rates ?? { policy: null, policyAsOf: "", yield10y: null, yieldAsOf: "" };
  }
}

type BoardHit = { at: number; board: FundamentalBoard };
const boardCache = new Map<string, BoardHit>();

async function readJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": UA },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export const getFundamentalBoard = createServerFn({ method: "POST" })
  .validator((data: { symbol: string }) => {
    const symbol = data && typeof data.symbol === "string" ? safeSymbol(data.symbol) : null;
    if (!symbol) throw new Error("Enter a symbol such as OGDC.");
    return { symbol };
  })
  .handler(async ({ data }): Promise<FundamentalBoard> => {
    const hit = boardCache.get(data.symbol);
    if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.board;
    const notes: string[] = [];
    const [investHtml, psxHtml, infoRows, epsRows, sectorRows] = await Promise.all([
      readHtml(`${INVESTIFY}/company/${encodeURIComponent(data.symbol)}/fundamentals`).catch(() => {
        notes.push("Investify did not open.");
        return "";
      }),
      readHtml(`${PSX}/company/${encodeURIComponent(data.symbol)}`).catch(() => {
        notes.push("PSX data portal did not open.");
        return "";
      }),
      readJson<KhiInfo[]>(`${KHI}/company/getcompinfo/${encodeURIComponent(data.symbol)}`),
      readJson<{ eps?: string; term?: string; year?: string }[]>(`${KHI}/company/getcompeps/${encodeURIComponent(data.symbol)}`),
      readJson<{ fullname?: string }[]>(`${KHI}/company/getsectorname/${encodeURIComponent(data.symbol)}`),
    ]);
    if (!infoRows) notes.push("KHI Stocks company file did not open.");
    const sector = sectorRows?.[0]?.fullname ?? "";
    const profile = profileFromKhi(infoRows?.[0] ?? null, sector);
    const groups = investHtml ? parseInvestifyFundamentals(investHtml) : [];
    const psx = psxHtml ? parsePsxCompany(psxHtml) : { financials: [], ratios: null, equity: [] };
    if (groups.length === 0 && psx.financials.length === 0 && profile.profile.length === 0) {
      throw new Error("No fundamental page for this symbol.");
    }
    const board: FundamentalBoard = {
      symbol: data.symbol,
      name: profile.name,
      sector: profile.sector,
      profile: profile.profile,
      groups,
      financials: psx.financials,
      ratios: psx.ratios,
      equity: psx.equity,
      annualEps: annualEps(epsRows ?? []),
      notes,
    };
    boardCache.set(data.symbol, { at: Date.now(), board });
    return board;
  });

export const getFundamentals = createServerFn({ method: "POST" })
  .validator((data: { symbol: string }) => {
    const symbol = data && typeof data.symbol === "string" ? safeSymbol(data.symbol) : null;
    if (!symbol) throw new Error("Enter a symbol such as MLCF.");
    return { symbol };
  })
  .handler(async ({ data }): Promise<FundamentalsPayload> => {
    const hit = cache.get(data.symbol);
    if (hit && Date.now() - hit.at < 6 * 60 * 60 * 1000) {
      const price = (await livePrice(data.symbol)) ?? hit.payload.price;
      return { ...hit.payload, price };
    }
    let html: string;
    try {
      html = await readHtml(`${PAGE}/financials/${encodeURIComponent(data.symbol)}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (message === "missing") throw new Error("No statement page for this symbol.");
      throw new Error(message || "The statement page could not be opened.");
    }
    const parsed = parseStatements(data.symbol, html);
    if ("error" in parsed) throw new Error(parsed.error);
    const [price, rates] = await Promise.all([livePrice(data.symbol), loadRates()]);
    const payload: FundamentalsPayload = { pack: parsed.pack, price, rates };
    cache.set(data.symbol, { at: Date.now(), payload });
    return payload;
  });
