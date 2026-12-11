import type { ScanRow } from "./scan.ts";

export type JournalStatus = "open" | "win" | "loss" | "breakeven";

export type JournalEntry = {
  id: string;
  savedAt: string;
  asOf: string;
  symbol: string;
  name: string;
  sector: string;
  bias: ScanRow["bias"];
  score: number;
  grade: string;
  close: number;
  entry: number;
  stop: number;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  risk: number;
  status: JournalStatus;
  exitPrice: number | null;
  rMultiple: number | null;
};

const KEY = "psx-swing-journal";

export function loadJournal(): JournalEntry[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as JournalEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveJournal(entries: JournalEntry[]) {
  localStorage.setItem(KEY, JSON.stringify(entries));
}

export function entryFromRow(row: ScanRow, asOf: string): JournalEntry | null {
  if (row.entry == null || row.stop == null || row.risk == null || row.risk <= 0) return null;
  return {
    id: `${row.symbol}-${row.bias}-${asOf}-${Date.now()}`,
    savedAt: new Date().toISOString(),
    asOf,
    symbol: row.symbol,
    name: row.name,
    sector: row.sector,
    bias: row.bias,
    score: row.score,
    grade: row.grade,
    close: row.close,
    entry: row.entry,
    stop: row.stop,
    tp1: row.tp1,
    tp2: row.tp2,
    tp3: row.tp3,
    risk: row.risk,
    status: "open",
    exitPrice: null,
    rMultiple: null,
  };
}

export function rMultipleFor(entry: JournalEntry, exitPrice: number): number {
  if (!(entry.risk > 0)) return 0;
  const raw = entry.bias === "LONG" ? (exitPrice - entry.entry) / entry.risk : (entry.entry - exitPrice) / entry.risk;
  return Math.round(raw * 100) / 100;
}

export function journalStats(entries: JournalEntry[]) {
  const closed = entries.filter((e) => e.status !== "open");
  const withR = closed.filter((e) => e.rMultiple != null);
  const wins = closed.filter((e) => e.status === "win").length;
  const avgR = withR.length ? withR.reduce((s, e) => s + (e.rMultiple ?? 0), 0) / withR.length : null;
  return {
    total: entries.length,
    closed: closed.length,
    winRate: closed.length ? wins / closed.length : null,
    avgR,
  };
}
