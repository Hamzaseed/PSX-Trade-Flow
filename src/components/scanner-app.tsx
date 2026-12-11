import { useEffect, useMemo, useRef, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ArrowUpRight, ChevronLeft, ChevronRight, Download, MoreHorizontal, RefreshCw, X } from "lucide-react";
import { AbcdPanel } from "@/components/abcd-panel";
import { AlertNotice, AlertsPanel } from "@/components/alerts-panel";
import { DailyReportPanel } from "@/components/daily-report-panel";
import { DeskPanel, LiveDayRail } from "@/components/desk-panel";
import { ElderPanel } from "@/components/elder-panel";
import { FundamentalsPanel } from "@/components/fundamentals-panel";
import { HistoryPanel } from "@/components/history-panel";
import { MarketWrap } from "@/components/market-wrap";
import { FipiPanel } from "@/components/fipi-panel";
import { WeeklyWrap } from "@/components/weekly-wrap";
import { PortfolioPanel } from "@/components/portfolio-panel";
import { PriceChart } from "@/components/price-chart";
import { RsiChartPanel } from "@/components/rsi-chart-panel";
import { SetupPanel } from "@/components/setup-panel";
import { IntradayDesk, IntradayPanel } from "@/components/intraday-panel";
import { TopTenPanel } from "@/components/top-ten-panel";
import { SwingDeskPanel } from "@/components/swing-desk-panel";
import type { Bar } from "@/lib/bars";
import { downloadCsv, rowsToCsv } from "@/lib/csv";
import { readForwardBook, readSnapshot, writeForwardBook, writeSnapshot, type CachedItem, type MissedShare } from "@/lib/idb";
import { getBenchmark, getBookQuotes, getEodBatch, getIndexTape, getLiveBoard, getPointBoard, getUniverse, type BookQuote, type IndexQuote, type LiveQuote, type PointRow, type PsxAlert } from "@/lib/psx.functions";
import { annotateRanks, atr, evaluateSymbol, marketRegimeOf, type ChartModel, type Grade, type ScanRow } from "@/lib/scan";
import { formatInt, formatPx, formatR, formatVol } from "@/lib/format";
import { DEFAULT_SETTINGS, loadSettings, sanitizeSettings, saveSettings, type Settings } from "@/lib/settings";
import { circuitFor } from "@/lib/circuit";
import { readElder } from "@/lib/elder";
import { confirmedSessionDate, formatSession, karachiStamp, scanCatchupDue, scanWindowDate } from "@/lib/time";
import {
  appendSignals,
  cappedFromSignal,
  elderSignal,
  forwardCsv,
  isActionable,
  notActionableReasons,
  resolveLog,
  signalFromRow,
  summarize,
  visitForwardBook,
  type ForwardBook,
  type ForwardSummary,
} from "@/lib/forward-test";

const WINDOW_KEY = "psx-swing-scan-window";
const SCORE_KEY = "psx-swing-score-model";

function loadScoreModel(): "v1" | "v2" {
  try {
    return localStorage.getItem(SCORE_KEY) === "v2" ? "v2" : "v1";
  } catch {
    return "v1";
  }
}

function windowMark(): string {
  try {
    return localStorage.getItem(WINDOW_KEY) ?? "";
  } catch {
    return "";
  }
}

function markScanWindow(windowId: string) {
  try {
    localStorage.setItem(WINDOW_KEY, windowId);
  } catch {
    /* private mode */
  }
}

function scanWindowOpen(now = new Date()): boolean {
  return scanCatchupDue(windowMark(), now);
}
const DISCLAIMER = "Scanner output, not financial advice";

function gapNote(count: number): string {
  return `${count} shares ke daily bars PSX feed mein nahi aaye (shayad kam trade ya band). Scan mein shamil nahi.`;
}

function canRetryMiss(error: string): boolean {
  return /timeout|timed out|busy|429|503|unavailable|aborted|did not answer/i.test(error);
}

function MissList({
  note,
  misses,
  scanning,
  onRescan,
}: {
  note: string;
  misses: MissedShare[];
  scanning: boolean;
  onRescan?: () => void;
}) {
  if (!note.includes("daily bars PSX feed") || misses.length === 0) return null;
  return (
    <div className="load-note is-list" role="status">
      <div className="load-note-list">
        <ul>
          {misses.map((item) => (
            <li key={item.symbol} title={item.error}>
              <b>{item.symbol}</b> {item.name}
            </li>
          ))}
        </ul>
        <p className="load-note-foot">
          {note}
          {onRescan && misses.some((item) => canRetryMiss(item.error)) ? (
            <button type="button" className="load-note-btn" onClick={onRescan} disabled={scanning}>
              Rescan
            </button>
          ) : null}
        </p>
      </div>
    </div>
  );
}
const BATCH = 3;

/** A saved scan is complete when almost every queued name came back with daily bars. */
function scanCovered(savedCount: number, universeCount: number): boolean {
  if (savedCount < 15) return false;
  const universe = universeCount > 0 ? universeCount : savedCount;
  const missed = Math.max(0, universe - savedCount);
  return missed <= Math.max(15, Math.round(universe * 0.06));
}

/** Stored scan text still says "one circuit". That check is the frozen 7.5% risk limit, not today's band. */
function showRiskLimit(text: string): string {
  return text
    .replaceAll("Stop wider than one circuit", "Stop wider than 7.5% risk limit")
    .replaceAll("stop wider than one circuit", "stop wider than the 7.5% risk limit")
    .replaceAll("stop inside one circuit", "stop inside the 7.5% risk limit")
    .replaceAll("one ordinary PSX circuit", "the 7.5% risk limit");
}

const btn =
  "btn-secondary inline-flex h-11 items-center justify-center gap-2 rounded-md px-3 text-sm font-medium disabled:opacity-50";
const btnAccent =
  "btn-primary inline-flex h-11 items-center justify-center gap-2 rounded-md px-3 text-sm font-semibold disabled:opacity-50";
const sideBtn =
  "inline-flex h-10 w-full items-center justify-start gap-1.5 rounded-md px-2 text-left text-sm font-medium disabled:opacity-50";
const topBtn = "inline-flex h-9 items-center justify-center rounded-md px-3 text-sm font-semibold disabled:opacity-50";
const field = "h-11 w-full rounded-md border border-line bg-bg px-3 text-sm text-fg";

type Phase = "scanning" | "ready" | "error";
type GradeFilter = "ALL" | "A" | "B" | "C";
type BiasFilter = "ALL" | "LONG" | "SHORT";

type Filters = {
  query: string;
  bias: BiasFilter;
  minScore: number;
  grade: GradeFilter;
  sector: string;
  nearDemand: boolean;
  baseBreakout: boolean;
  nearLiquidity: boolean;
  volumeExpansion: boolean;
  nearHigh52: boolean;
  trending: boolean;
  beatingIndex: boolean;
  kmiOnly: boolean;
  actionableOnly: boolean;
};

type Stats = {
  universe: number;
  done: number;
  history: number;
  illiquid: number;
  flat: number;
  failed: number;
};

const EMPTY_STATS: Stats = { universe: 0, done: 0, history: 0, illiquid: 0, flat: 0, failed: 0 };

const GRADE_RANK: Record<Grade, number> = { A: 3, B: 2, C: 1, D: 0 };

type SortKey =
  | "symbol"
  | "name"
  | "sector"
  | "close"
  | "bias"
  | "score"
  | "grade"
  | "impulse"
  | "weekly"
  | "entry"
  | "stop"
  | "tp1"
  | "tp2"
  | "tp3"
  | "next"
  | "r"
  | "shares"
  | "demand"
  | "base"
  | "buy"
  | "sell"
  | "liq"
  | "dist"
  | "vol"
  | "off52"
  | "high52"
  | "low52"
  | "rsi"
  | "adx"
  | "bear"
  | "bull"
  | "rs";

const COLUMNS: { key: SortKey | null; label: string; title?: string }[] = [
  { key: "symbol", label: "Symbol" },
  { key: "close", label: "Close" },
  { key: "bias", label: "Bias" },
  { key: "score", label: "Score" },
  { key: "grade", label: "Checklist score", title: "Sharton ki ginti hai, jeet ki probability nahi." },
  { key: "impulse", label: "Impulse" },
  { key: "weekly", label: "Weekly" },
  { key: "rsi", label: "RSI" },
  { key: "adx", label: "ADX" },
  { key: "entry", label: "Entry" },
  { key: "stop", label: "SL" },
  { key: "tp1", label: "TP1" },
  { key: "tp2", label: "TP2" },
  { key: "tp3", label: "TP3" },
  { key: "next", label: "Next" },
  { key: "r", label: "R" },
  { key: "shares", label: "Shares" },
  { key: "demand", label: "Demand" },
  { key: "base", label: "Base" },
  { key: "buy", label: "Buy" },
  { key: "sell", label: "Sell" },
  { key: "liq", label: "Liq" },
  { key: "dist", label: "Dist" },
  { key: "vol", label: "Vol" },
  { key: "off52", label: "Off 52w" },
  { key: "high52", label: "52w H" },
  { key: "low52", label: "52w L" },
  { key: "bear", label: "Bear" },
  { key: "bull", label: "Bull" },
  { key: "rs", label: "RS" },
];

function shownScore(row: ScanRow, model: "v1" | "v2") {
  return model === "v2" ? (row.scoreV2 ?? row.score) : row.score;
}

function shownGrade(row: ScanRow, model: "v1" | "v2"): Grade {
  return model === "v2" ? (row.gradeV2 ?? row.grade) : row.grade;
}

function sortValue(row: ScanRow, key: SortKey, model: "v1" | "v2" = "v1"): number | string | null {
  switch (key) {
    case "symbol":
      return row.symbol;
    case "name":
      return row.name;
    case "sector":
      return row.sector;
    case "close":
      return row.close;
    case "bias":
      return row.bias === "LONG" ? 2 : row.bias === "SHORT" ? 1 : 0;
    case "score":
      return shownScore(row, model);
    case "grade":
      return GRADE_RANK[shownGrade(row, model)];
    case "impulse":
      return row.impulse;
    case "weekly":
      return row.weeklyTrend;
    case "entry":
      return row.entry;
    case "stop":
      return row.stop;
    case "tp1":
      return row.tp1;
    case "tp2":
      return row.tp2;
    case "tp3":
      return row.tp3;
    case "next":
      return row.nextLevel;
    case "r":
      return row.rToLevel;
    case "shares":
      return row.shares;
    case "demand":
      return row.nearDemand ? 1 : 0;
    case "base":
      return (row.bias === "SHORT" ? row.baseBreakdown : row.baseBreakout) ? 1 : 0;
    case "buy":
      return row.buySide;
    case "sell":
      return row.sellSide;
    case "liq":
      return row.liquiditySide;
    case "dist":
      return row.liquidityDist;
    case "vol":
      return row.volMultiple;
    case "off52":
      return row.distHigh52;
    case "high52":
      return row.high52;
    case "low52":
      return row.low52;
    case "rsi":
      return row.rsi;
    case "adx":
      return row.adx;
    case "bear":
      return row.bearPower;
    case "bull":
      return row.bullPower;
    case "rs":
      return row.rs20;
  }
}

function compareRows(a: ScanRow, b: ScanRow, key: SortKey, dir: "asc" | "desc", model: "v1" | "v2" = "v1") {
  const av = sortValue(a, key, model);
  const bv = sortValue(b, key, model);
  const emptyA = av == null || av === "";
  const emptyB = bv == null || bv === "";
  if (emptyA && emptyB) return a.symbol.localeCompare(b.symbol);
  if (emptyA) return 1;
  if (emptyB) return -1;
  let delta = 0;
  if (typeof av === "number" && typeof bv === "number") delta = av - bv;
  else delta = String(av).localeCompare(String(bv));
  if (dir === "desc") delta = -delta;
  return delta || a.symbol.localeCompare(b.symbol);
}

function dominantDate(items: CachedItem[], fallback: string) {
  const counts = new Map<string, number>();
  for (const item of items) {
    const time = item.bars[item.bars.length - 1]?.time;
    if (!time) continue;
    counts.set(time, (counts.get(time) ?? 0) + 1);
  }
  let best = fallback;
  let n = -1;
  for (const [date, count] of counts) {
    if (count > n) {
      best = date;
      n = count;
    }
  }
  return best;
}

function biasRank(bias: ScanRow["bias"]) {
  if (bias === "LONG") return 0;
  if (bias === "SHORT") return 1;
  return 2;
}

function byDesk(a: ScanRow, b: ScanRow) {
  return biasRank(a.bias) - biasRank(b.bias) || b.score - a.score || a.symbol.localeCompare(b.symbol);
}

function fold(items: CachedItem[], settings: Settings, session: string, benchmark: Bar[] = [], kmi: ReadonlySet<string> = new Set()) {
  const rows: ScanRow[] = [];
  const charts = new Map<string, ChartModel>();
  const skips: Record<string, string> = {};
  const stats: Stats = { universe: items.length, done: items.length, history: 0, illiquid: 0, flat: 0, failed: 0 };
  const regime = marketRegimeOf(benchmark, session);
  for (const item of items) {
    if (item.bars.length === 0) {
      stats.failed += 1;
      skips[item.symbol] = "No daily history returned.";
      continue;
    }
    const evaluated = evaluateSymbol(item, item.bars, settings, session, benchmark, kmi, { marketRegime: regime });
    if (evaluated.row && evaluated.chart) {
      rows.push(evaluated.row);
      charts.set(item.symbol, evaluated.chart);
    } else if (evaluated.skip) {
      skips[item.symbol] = evaluated.skip;
      if (evaluated.skip.startsWith("Only") || evaluated.skip.startsWith("Needs")) stats.history += 1;
      else if (evaluated.skip.startsWith("Illiquid")) stats.illiquid += 1;
      else stats.flat += 1;
    }
  }
  annotateRanks(rows);
  rows.sort(byDesk);
  return { rows, charts, skips, stats };
}

function KarachiClock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  if (!now) return <div className="rail-clock" />;
  const date = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi",
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
  })
    .format(now)
    .replace(",", "")
    .toUpperCase();
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Karachi",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(now);
  return (
    <div className="rail-clock">
      <p className="rail-date">{date}</p>
      <p className="rail-time">{time}</p>
      <p className="rail-zone">PKT</p>
    </div>
  );
}

function signed(n: number) {
  const text = formatR(Math.abs(n));
  if (n > 0) return `+${text}`;
  if (n < 0) return `−${text}`;
  return text;
}

function ribbonPoints(points: Array<[number, number]>, width: number) {
  const left: Array<[number, number]> = [];
  const right: Array<[number, number]> = [];
  for (let i = 0; i < points.length; i += 1) {
    const prev = points[Math.max(0, i - 1)] ?? points[i]!;
    const next = points[Math.min(points.length - 1, i + 1)] ?? points[i]!;
    const current = points[i]!;
    let dx = next[0] - prev[0];
    let dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    left.push([current[0] + -dy * width, current[1] + dx * width]);
    right.push([current[0] - -dy * width, current[1] - dx * width]);
  }
  const last = points[points.length - 1] ?? [0, 0];
  const before = points[points.length - 2] ?? last;
  let dx = last[0] - before[0];
  let dy = last[1] - before[1];
  const len = Math.hypot(dx, dy) || 1;
  dx /= len;
  dy /= len;
  const wing = width * 1.85;
  const tip: [number, number] = [last[0] + dx * width * 2.6, last[1] + dy * width * 2.6];
  const head: Array<[number, number]> = [
    [last[0] + -dy * wing, last[1] + dx * wing],
    tip,
    [last[0] - -dy * wing, last[1] - dx * wing],
  ];
  return [...left, ...head, ...[...right].reverse()];
}

function IndexArrow({ direction }: { direction: "up" | "down" | "flat" }) {
  const face = direction === "up" ? "#3dce7a" : direction === "down" ? "#ff6b78" : "#8fa8b0";
  const side = direction === "up" ? "#0c5c34" : direction === "down" ? "#8d2030" : "#465e66";
  const up: Array<[number, number]> = [
    [6, 58],
    [30, 38],
    [46, 48],
    [74, 22],
    [90, 32],
    [112, 12],
  ];
  const points = direction === "down" ? up.map(([x, y]) => [x, 70 - y] as [number, number]) : up;
  const facePts = ribbonPoints(points, 5.5).map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const sidePts = ribbonPoints(points, 5.5).map(([x, y]) => `${(x + 2.5).toFixed(1)},${(y + 3).toFixed(1)}`).join(" ");
  return (
    <svg viewBox="0 0 132 78" className="index-arrow" preserveAspectRatio="xMaxYMid meet" aria-hidden="true">
      <g className="index-arrow-grid">
        {[16, 32, 48, 64].map((y) => (
          <line key={`h${y}`} x1="8" x2="128" y1={y} y2={y} />
        ))}
        {[28, 52, 76, 100, 124].map((x) => (
          <line key={`v${x}`} y1="4" y2="74" x1={x} x2={x} />
        ))}
      </g>
      <polygon points={sidePts} fill={side} />
      <polygon points={facePts} fill={face} />
    </svg>
  );
}

function PsxMark() {
  return (
    <svg viewBox="0 0 72 72" className="size-16 shrink-0" aria-hidden="true">
      <rect x="2" y="2" width="68" height="68" rx="16" fill="var(--color-bg)" stroke="var(--color-accent)" strokeWidth="2" />
      <path d="M18 46 V34" stroke="var(--color-up)" strokeWidth="5" strokeLinecap="round" />
      <path d="M30 46 V26" stroke="var(--color-up)" strokeWidth="5" strokeLinecap="round" />
      <path d="M42 46 V20" stroke="var(--color-accent)" strokeWidth="5" strokeLinecap="round" />
      <path d="M54 46 V14" stroke="var(--color-accent)" strokeWidth="5" strokeLinecap="round" />
      <text x="36" y="62" textAnchor="middle" fill="var(--color-fg)" fontSize="12" fontFamily="inherit" fontWeight="700">
        PSX
      </text>
    </svg>
  );
}

function TabMark({ id, className = "size-11", line = false }: { id: string; className?: string; line?: boolean }) {
  if (line) {
    const pen = { fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
    return (
      <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
        {id === "live" ? (
          <>
            <circle cx="12" cy="12" r="3" {...pen} />
            <circle cx="12" cy="12" r="7" {...pen} />
          </>
        ) : id === "scan" ? (
          <>
            <circle cx="10.5" cy="10.5" r="5.5" {...pen} />
            <path d="M15 15 L20 20" {...pen} />
          </>
        ) : id === "fundamentals" ? (
          <path d="M5 18 V11 M10 18 V6 M15 18 V9 M20 18 V13" {...pen} />
        ) : id === "portfolio" ? (
          <>
            <circle cx="12" cy="12" r="7" {...pen} />
            <path d="M12 12 L12 5 A7 7 0 0 1 18 10 Z" {...pen} />
          </>
        ) : id === "report" ? (
          <>
            <path d="M7 4 H14 L18 8 V20 H7 Z" {...pen} />
            <path d="M14 4 V8 H18 M9 12 H15 M9 16 H13" {...pen} />
          </>
        ) : id === "top" ? (
          <path d="M5 18 V12 M10 18 V7 M15 18 V10 M20 18 V4" {...pen} />
        ) : id === "more" ? (
          <>
            <circle cx="6.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
            <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
            <circle cx="17.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
          </>
        ) : (
          <>
            <path d="M6 9 A4 4 0 0 1 18 9" {...pen} />
            <path d="M8 16 H16 L14.5 9 H9.5 Z" {...pen} />
          </>
        )}
      </svg>
    );
  }
  const gold = "#e4c56a";
  const up = "#8ee7b8";
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <rect x="1.5" y="1.5" width="45" height="45" rx="12" fill="#0c3e48" stroke={gold} strokeWidth="1.6" />
      {id === "live" ? (
        <>
          <circle cx="24" cy="24" r="4" fill={up} />
          <circle cx="24" cy="24" r="9" fill="none" stroke={up} strokeWidth="1.6" opacity="0.7" />
          <circle cx="24" cy="24" r="14" fill="none" stroke={gold} strokeWidth="1.4" opacity="0.8" />
        </>
      ) : id === "scan" ? (
        <>
          <circle cx="21" cy="21" r="8" fill="none" stroke={gold} strokeWidth="2.2" />
          <path d="M27 27 L35 35" stroke={up} strokeWidth="2.6" strokeLinecap="round" />
          <path d="M17 22 L20 18 L23 21" fill="none" stroke={up} strokeWidth="1.6" strokeLinecap="round" />
        </>
      ) : id === "fundamentals" ? (
        <>
          <path d="M14 34 V22" stroke={up} strokeWidth="3" strokeLinecap="round" />
          <path d="M22 34 V16" stroke={gold} strokeWidth="3" strokeLinecap="round" />
          <path d="M30 34 V20" stroke={up} strokeWidth="3" strokeLinecap="round" />
          <path d="M14 14 H34" stroke={gold} strokeWidth="1.6" strokeLinecap="round" />
        </>
      ) : id === "portfolio" ? (
        <>
          <circle cx="24" cy="24" r="11" fill="none" stroke={gold} strokeWidth="2" />
          <path d="M24 13 A11 11 0 0 1 35 24 L24 24 Z" fill={up} />
        </>
      ) : id === "report" ? (
        <>
          <rect x="15" y="10" width="18" height="26" rx="2" fill="none" stroke={gold} strokeWidth="2" />
          <path d="M19 18 H29 M19 24 H29 M19 30 H25" stroke={up} strokeWidth="1.7" strokeLinecap="round" />
        </>
      ) : id === "top" ? (
        <>
          <path d="M14 34 V24" stroke={gold} strokeWidth="3.2" strokeLinecap="round" />
          <path d="M24 34 V14" stroke={up} strokeWidth="3.2" strokeLinecap="round" />
          <path d="M34 34 V20" stroke={gold} strokeWidth="3.2" strokeLinecap="round" />
        </>
      ) : id === "alerts" ? (
        <>
          <path d="M24 12 V14" stroke={gold} strokeWidth="2" strokeLinecap="round" />
          <path d="M16 30 H32 L29 18 A5 5 0 0 0 19 18 Z" fill="none" stroke={gold} strokeWidth="2" strokeLinejoin="round" />
          <path d="M21 32 A3 3 0 0 0 27 32" fill="none" stroke={up} strokeWidth="2" strokeLinecap="round" />
        </>
      ) : id === "rsi" ? (
        <path d="M10 28 C16 28 18 14 24 14 C30 14 32 34 38 34" fill="none" stroke={up} strokeWidth="2.2" strokeLinecap="round" />
      ) : id === "setup" ? (
        <>
          <rect x="12" y="26" width="24" height="10" rx="2" fill="none" stroke={gold} strokeWidth="2" />
          <path d="M16 26 V16 H32" fill="none" stroke={up} strokeWidth="2" strokeLinecap="round" />
        </>
      ) : id === "abcd" ? (
        <path d="M12 32 L20 16 L28 28 L38 12" fill="none" stroke={gold} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      ) : id === "elder" ? (
        <>
          <path d="M12 30 H36" stroke={gold} strokeWidth="1.5" />
          <path d="M14 26 L22 18 L30 24 L36 14" fill="none" stroke={up} strokeWidth="2.2" strokeLinecap="round" />
        </>
      ) : (
        <path d="M12 30 L20 20 L26 25 L36 14" fill="none" stroke={up} strokeWidth="2.4" strokeLinecap="round" />
      )}
    </svg>
  );
}

function sectionCopy(tab: string): [string, string] {
  if (tab === "scan") return ["SCANNER", "Setups, grades and levels"];
  if (tab === "desk") return ["SWING DESK", "Entry, stop and targets"];
  if (tab === "fundamentals") return ["FUNDAMENTALS", "Earnings, value and models"];
  if (tab === "portfolio") return ["PORTFOLIO", "Holdings and trades"];
  if (tab === "report") return ["DAILY REPORT", "Long setups for the session"];
  if (tab === "top") return ["TOP 10", "Names that agree after 17:00"];
  if (tab === "intraday") return ["INTRADAY", "Upside names still moving"];
  if (tab === "rsi") return ["RSI CHART", "EMA, RSI, Stoch and MACD"];
  if (tab === "setup") return ["DEMAND ZONE", "Lower cap and demand zone"];
  if (tab === "abcd") return ["ABCD", "Major swing, fib and RSI"];
  if (tab === "alerts") return ["PSX ALERTS", "Material, disclosure and results"];
  if (tab === "elder") return ["ELDER", "Triple screen for PSX swings"];
  if (tab === "price") return ["PRICE", "Today, five years, and from listing"];
  if (tab === "gainer") return ["GAINERS", "Strongest moves today"];
  if (tab === "loser") return ["LOSERS", "Weakest moves today"];
  if (tab === "points") return ["CONTRIBUTOR", "Who moves the index"];
  if (tab === "heat") return ["HEATMAP", "The market in one view"];
  if (tab === "wrap") return ["DAILY WRAP", "How the session closed"];
  if (tab === "week") return ["WEEKLY", "The week in one view"];
  if (tab === "fipi") return ["FIPI / LIPI", "Who bought, by sector"];
  return ["LIVE", "Prices, tape and the session"];
}

function TabBanner({ tab }: { tab: string }) {
  const [title, note] = sectionCopy(tab);
  return (
    <div className="tab-banner">
      <TabMark id={tab} className="size-6 shrink-0" />
      <div className="min-w-0">
        <h2 className="banner-title">{title}</h2>
        <p className="text-xs text-white/80">{note}</p>
      </div>
    </div>
  );
}
function BrandSeal({ compact = false }: { compact?: boolean }) {
  return <img src="/brand-mark.png" alt="" className={`relative z-10 w-auto shrink-0 object-contain ${compact ? "h-14" : "h-[4.6rem]"}`} />;
}

function DeskBanner({ kse }: { kse: { value: number; change: number; changePct: number } | null }) {
  const up = kse != null && kse.change > 0;
  const down = kse != null && kse.change < 0;
  return (
    <div className="market-banner banner-plate relative flex w-full items-center overflow-hidden">
      <img
        src="/banner-flow4.jpg"
        alt=""
        className="pointer-events-none absolute inset-0 h-full w-full object-cover object-[center_42%]"
      />
      <BrandSeal />
      <div className="relative z-10 min-w-0 flex-1 pl-4">
        <p className="banner-kicker">PAKISTAN STOCK EXCHANGE</p>
        <h1 className="banner-title">PSX Swing Desk</h1>
        <p className={`mt-1 font-mono text-xs ${up ? "text-[#9ee7c3]" : down ? "text-[#ffb3be]" : "text-white/70"}`}>
          KSE100 {kse ? `${formatPx(kse.value)}  ${kse.change > 0 ? "+" : ""}${formatR(kse.change)} (${kse.changePct > 0 ? "+" : ""}${formatR(kse.changePct)}%)` : "Waiting"}
        </p>
      </div>
    </div>
  );
}

function ThemeSwitch({ theme, onChange }: { theme: "light" | "dark"; onChange: (theme: "light" | "dark") => void }) {
  return (
    <div className="theme-toggle" role="group" aria-label="Appearance">
      <button type="button" className={theme === "light" ? "is-on" : ""} aria-pressed={theme === "light"} onClick={() => onChange("light")}>
        Light
      </button>
      <button type="button" className={theme === "dark" ? "is-on" : ""} aria-pressed={theme === "dark"} onClick={() => onChange("dark")}>
        Dark
      </button>
    </div>
  );
}

function formatMln(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n <= 0) return "—";
  return `${(n / 1_000_000).toLocaleString("en-PK", { minimumFractionDigits: 3, maximumFractionDigits: 3 })}m`;
}

function ShellBanner({ tape, quotes, theme }: { tape: IndexQuote[]; quotes: LiveQuote[]; theme: "light" | "dark" }) {
  const listed = tape.filter((item) => item.symbol !== "KSEALL");
  const [symbol, setSymbol] = useState("KSE100");
  const at = Math.max(0, listed.findIndex((item) => item.symbol === symbol));
  const row = listed[at] ?? null;
  const market = tape.find((item) => item.symbol === "KSEALL") ?? null;
  const step = (dir: number) => {
    if (listed.length === 0) return;
    const next = listed[(at + dir + listed.length) % listed.length];
    if (next) setSymbol(next.symbol);
  };
  let adv = 0;
  let dec = 0;
  let unc = 0;
  for (const quote of quotes) {
    if (quote.change > 0) adv += 1;
    else if (quote.change < 0) dec += 1;
    else if (quote.volume > 0) unc += 1;
  }
  const counted = adv + dec + unc > 0;
  const prev = row ? row.value - row.change : null;
  const hiDelta = row?.high != null && prev != null ? row.high - prev : null;
  const loDelta = row?.low != null && prev != null ? row.low - prev : null;
  const hiPct = hiDelta != null && prev ? (hiDelta / prev) * 100 : null;
  const loPct = loDelta != null && prev ? (loDelta / prev) * 100 : null;
  const tone = (n: number | null) => (n == null ? "" : n > 0 ? "is-up" : n < 0 ? "is-down" : "");
  const move = (delta: number | null, pct: number | null) => {
    if (delta == null || pct == null) return "—";
    const arrow = delta > 0 ? "▲" : delta < 0 ? "▼" : "";
    return `(${signed(delta)} ${arrow} ${signed(pct)}%)`.replace("  ", " ");
  };
  return (
    <div className="market-banner banner-plate relative w-full">
      <img
        src={theme === "dark" ? "/banner-dark.png?v=title" : "/banner-light.png?v=title"}
        alt="PSX Trade Flow"
        width={3840}
        height={524}
        className="banner-photo"
      />
      <div className="index-strip" aria-label="KSE indices">
        <span className="index-strip-brand">KSE Indices</span>
        <button type="button" className="index-strip-arrow" aria-label="Previous index" onClick={() => step(-1)}>
          <ChevronLeft className="size-4" aria-hidden="true" />
        </button>
        <span className="index-strip-name">{row?.label ?? "KSE-100"}</span>
        <button type="button" className="index-strip-arrow" aria-label="Next index" onClick={() => step(1)}>
          <ChevronRight className="size-4" aria-hidden="true" />
        </button>
        <span className={`index-strip-px ${tone(row?.change ?? null)}`}>
          {row ? formatPx(row.value) : "—"}
          <span>{row ? move(row.change, row.changePct) : ""}</span>
        </span>
        <span className="index-strip-stat">
          High: <b>{row?.high != null ? formatPx(row.high) : "—"}</b> <span className={tone(hiDelta)}>{move(hiDelta, hiPct)}</span>
        </span>
        <span className="index-strip-stat">
          Low: <b>{row?.low != null ? formatPx(row.low) : "—"}</b> <span className={tone(loDelta)}>{move(loDelta, loPct)}</span>
        </span>
        <span className="index-strip-stat">Adv: <b className="is-up">{counted ? formatInt(adv) : "—"}</b></span>
        <span className="index-strip-stat">Dec: <b className="is-down">{counted ? formatInt(dec) : "—"}</b></span>
        <span className="index-strip-stat">Unc: <b>{counted ? formatInt(unc) : "—"}</b></span>
        <span className="index-strip-stat">Vol: <b>{formatMln(row?.volume)}</b></span>
        <span className="index-strip-stat">Mkt. Vol: <b>{formatMln(market?.volume)}</b></span>
      </div>
    </div>
  );
}

function IndexCards({ items }: { items: IndexQuote[] }) {
  return (
    <>
      {(["KSE-100", "KSE-30", "KMI-30"] as const).map((label) => {
        const row = items.find((item) => item.label === label);
        const up = row != null && row.change > 0;
        const down = row != null && row.change < 0;
        return (
          <div key={label} className="rail-index">
            <IndexArrow direction={up ? "up" : down ? "down" : "flat"} />
            <div className="index-top">
              <p className="rail-index-name">{label}</p>
              <span className={`index-chip ${up ? "is-up" : down ? "is-down" : ""}`}>
                {row ? `${signed(row.changePct)}%` : "—"}
              </span>
            </div>
            <p className="index-digits">{row ? formatInt(Math.round(row.value)) : "—"}</p>
            <p className={`rail-index-move ${up ? "is-up" : down ? "is-down" : ""}`}>
              {row ? signed(row.change) : "—"}
            </p>
          </div>
        );
      })}
    </>
  );
}

export function ScannerApp() {
  const initialSession = confirmedSessionDate();
  const [phase, setPhase] = useState<Phase>("ready");
  const [error, setError] = useState<string | null>(null);
  const [progressLabel, setProgressLabel] = useState("Checking today's cache");
  const [stats, setStats] = useState<Stats>(EMPTY_STATS);
  const [rows, setRows] = useState<ScanRow[]>([]);
  const [skips, setSkips] = useState<Record<string, string>>({});
  const [asOf, setAsOf] = useState(initialSession);
  const [session, setSession] = useState(initialSession);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [scanDue, setScanDue] = useState(false);
  const [tab, setTab] = useState<"scan" | "live" | "fundamentals" | "portfolio" | "report" | "top" | "intraday" | "rsi" | "setup" | "alerts" | "elder" | "abcd" | "price">("live");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  useEffect(() => {
    const saved = window.localStorage.getItem("psx-theme");
    if (saved === "dark" || saved === "light") setTheme(saved);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem("psx-theme", theme);
  }, [theme]);
  const [moreOpen, setMoreOpen] = useState(false);
  const [toolMenuOpen, setToolMenuOpen] = useState(false);
  const [liveView, setLiveView] = useState<"board" | "desk" | "intraday" | "gainer" | "loser" | "points" | "heat" | "wrap" | "week" | "fipi">("board");
  useEffect(() => {
    const [title] = sectionCopy(tab === "live" ? liveView : tab);
    document.title = `${title} · PSX Trade Flow`;
  }, [tab, liveView]);
  const [selected, setSelected] = useState<string | null>(null);
  const [scanPeek, setScanPeek] = useState<string | null>(null);
  const [liveSymbol, setLiveSymbol] = useState<string | null>(null);
  const [rsiSymbol, setRsiSymbol] = useState("");
  const [deskFocus, setDeskFocus] = useState<string | null>(null);
  const [deskSymbol, setDeskSymbol] = useState<string | null>(null);
  const [deskHome, setDeskHome] = useState(0);
  const [rsiHome, setRsiHome] = useState(0);
  const [intradaySymbol, setIntradaySymbol] = useState<string | null>(null);
  const [intradayStart, setIntradayStart] = useState<"setup" | "m15">("setup");
  const [setupHome, setSetupHome] = useState(0);
  const [setupSymbol, setSetupSymbol] = useState("");
  const [abcdSymbol, setAbcdSymbol] = useState("");
  const [abcdHome, setAbcdHome] = useState(0);
  const [elderSymbol, setElderSymbol] = useState("");
  const [elderHome, setElderHome] = useState(0);
  const [priceSymbol, setPriceSymbol] = useState("");
  const [priceHome, setPriceHome] = useState(0);
  const [activeSymbol, setActiveSymbol] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [cachedNote, setCachedNote] = useState("");
  const [misses, setMisses] = useState<MissedShare[]>([]);
  const [tape, setTape] = useState<{ sessionOpen: boolean; items: IndexQuote[] }>({ sessionOpen: false, items: [] });
  const [liveBoard, setLiveBoard] = useState<{ sessionOpen: boolean; at: number; items: LiveQuote[] } | null>(null);
  const [circuitNotes, setCircuitNotes] = useState<PsxAlert[]>([]);
  const circuitSeen = useRef<Map<string, string> | null>(null);
  const [logos, setLogos] = useState<Map<string, string>>(new Map());
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>({
    query: "",
    bias: "ALL",
    minScore: 0,
    grade: "ALL",
    sector: "ALL",
    nearDemand: false,
    baseBreakout: false,
    nearLiquidity: false,
    volumeExpansion: false,
    nearHigh52: false,
    trending: false,
    beatingIndex: false,
    kmiOnly: false,
    actionableOnly: false,
  });
  const [forwardBook, setForwardBook] = useState<ForwardBook | null>(null);
  const forwardChain = useRef(Promise.resolve());
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "score", dir: "desc" });
  const [scoreModel, setScoreModel] = useState<"v1" | "v2">("v1");
  const [checklistOpen, setChecklistOpen] = useState(false);

  const chartsRef = useRef(new Map<string, ChartModel>());
  const seriesRef = useRef<CachedItem[]>([]);
  const benchmarkRef = useRef<Bar[]>([]);
  const kmiRef = useRef<Set<string>>(new Set());
  const settingsRef = useRef(settings);
  const sessionRef = useRef(session);
  const phaseRef = useRef(phase);
  const savedSessionRef = useRef("");
  const abortRef = useRef<AbortController | null>(null);
  const scanLockRef = useRef(false);
  const scanGenRef = useRef(0);
  const kickRef = useRef<(force?: boolean) => void>(() => {});
  const finishedWindowRef = useRef("");
  const fillOnlyRef = useRef(false);
  const floorRef = useRef({ minAvgVolume: Number.POSITIVE_INFINITY, minPrice: Number.POSITIVE_INFINITY });
  const liveBoardRef = useRef(liveBoard);
  const runScanRef = useRef<(force: boolean, signal: AbortSignal) => Promise<boolean>>(async () => false);

  settingsRef.current = settings;
  sessionRef.current = session;
  phaseRef.current = phase;
  liveBoardRef.current = liveBoard;

  const skipScoreSave = useRef(true);

  useEffect(() => {
    setScoreModel(loadScoreModel());
  }, []);
  useEffect(() => {
    if (skipScoreSave.current) {
      skipScoreSave.current = false;
      return;
    }
    try {
      localStorage.setItem(SCORE_KEY, scoreModel);
    } catch {
      /* private mode */
    }
  }, [scoreModel]);

  useEffect(() => {
    forwardChain.current = forwardChain.current.then(async () => {
      const book = await readForwardBook();
      const visited = visitForwardBook(book);
      if (visited.book !== book) {
        try {
          await writeForwardBook(visited.book);
        } catch {
          /* this browser could not store the log */
        }
      }
      setForwardBook(visited.book);
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (phase !== "ready" || !session || rows.length === 0) return;
    const sessionNow = session;
    const listed = rows;
    const bars = new Map(seriesRef.current.map((item) => [item.symbol, item.bars]));
    forwardChain.current = forwardChain.current.then(async () => {
      const existing = await readForwardBook();
      const visited = visitForwardBook(existing);
      let book = visited.book;
      if (sessionNow === visited.allowSession) {
        const incoming = [];
        for (const row of listed) {
          const history = bars.get(row.symbol) ?? [];
          const signal = signalFromRow(row, sessionNow);
          if (signal && !book.missed.includes(signal.date)) {
            incoming.push(signal);
            const series = atr(history, 14);
            const atrNow = series[series.length - 1] ?? null;
            const capped = cappedFromSignal(signal, atrNow);
            if (capped) incoming.push(capped);
          }
          const elder = readElder(row.symbol, row.name, history);
          if (elder?.long) {
            const third = elderSignal(row.symbol, sessionNow, history);
            if (third) incoming.push(third);
          }
        }
        const appended = appendSignals(book.records, incoming, book.missed);
        if (appended !== book.records) book = { ...book, records: appended };
      }
      const resolved = resolveLog(book.records, bars);
      if (resolved !== book.records) book = { ...book, records: resolved };
      if (book !== existing) {
        try {
          await writeForwardBook(book);
        } catch {
          /* this browser could not store the log */
        }
      }
      setForwardBook(book);
    }).catch(() => undefined);
  }, [rows, session, phase]);

  kickRef.current = (force = false) => {
    if (scanLockRef.current || phaseRef.current === "scanning") return;
    if (!force && (finishedWindowRef.current === scanWindowDate() || !scanWindowOpen())) {
      setScanDue(false);
      return;
    }
    const gen = ++scanGenRef.current;
    scanLockRef.current = true;
    const ac = new AbortController();
    abortRef.current?.abort();
    abortRef.current = ac;
    void runScanRef.current(true, ac.signal).finally(() => {
      if (scanGenRef.current !== gen) return;
      scanLockRef.current = false;
      setScanDue(scanWindowOpen());
    });
  };

  const publish = (items: CachedItem[], active: Settings, activeSession: string, benchmark: Bar[] = benchmarkRef.current, counts?: { universe: number; done: number }) => {
    if (benchmark.length > 0) benchmarkRef.current = benchmark;
    seriesRef.current = items;
    const folded = fold(items, active, activeSession, benchmarkRef.current, kmiRef.current);
    chartsRef.current = folded.charts;
    setRows(folded.rows);
    setSkips(folded.skips);
    setStats(
      counts
        ? {
            ...folded.stats,
            universe: counts.universe,
            done: counts.done,
            failed: Math.max(folded.stats.failed, Math.max(0, counts.universe - items.filter((item) => item.bars.length > 0).length)),
          }
        : folded.stats,
    );
    setSelected((current) => (current && !folded.rows.some((row) => row.symbol === current) ? null : current));
  };

  runScanRef.current = async (force, signal) => {
    const fillOnly = fillOnlyRef.current;
    fillOnlyRef.current = false;
    const seed = fillOnly ? seriesRef.current.filter((item) => item.bars.length > 0) : [];
    const windowId = scanWindowDate();
    setPhase("scanning");
    setError(null);
    setNote(null);
    if (!fillOnly) setSelected(null);
    const activeSettings = settingsRef.current;
    if (!force) {
      setProgressLabel("Checking today's cache");
      const snap = await readSnapshot();
      if (signal.aborted) return false;
      const today = confirmedSessionDate();
      if (snap && snap.session === today && snap.items.length > 0) {
        const saved = snap.items.filter((item) => item.bars.length > 0);
        if (scanCovered(saved.length, snap.universe ?? 0)) {
          setSession(snap.session);
          savedSessionRef.current = snap.session;
          setAsOf(snap.asOf || snap.session);
          floorRef.current = {
            minAvgVolume: activeSettings.minAvgVolume,
            minPrice: activeSettings.minPrice,
          };
          const counts = { universe: snap.universe && snap.universe > 0 ? snap.universe : saved.length, done: snap.done && snap.done > 0 ? snap.done : saved.length };
          publish(saved, activeSettings, snap.session, benchmarkRef.current, counts);
          void getBenchmark()
            .then((bench) => {
              if (signal.aborted) return;
              if (bench.kmi.length > 0) kmiRef.current = new Set(bench.kmi);
              if (bench.bars.length < 100 && bench.kmi.length === 0) return;
              publish(saved, settingsRef.current, snap.session, bench.bars, counts);
            })
            .catch(() => undefined);
          setCachedNote("Loaded the saved scan for this session.");
          setPhase("ready");
          return false;
        }
      }
    }
    if (!fillOnly) {
      setCachedNote("");
      setStats(EMPTY_STATS);
    }
    setProgressLabel("Loading the KSE All Share list");
    let universe: Awaited<ReturnType<typeof getUniverse>> | null = null;
    let universeError = "Could not reach the PSX data portal.";
    for (let attempt = 0; attempt < 2 && !universe; attempt++) {
      try {
        universe = await getUniverse();
      } catch (err) {
        if (signal.aborted) return false;
        const message = err instanceof Error ? err.message : "";
        universeError = /503|busy|unavailable|timeout|aborted/i.test(message)
          ? "The data feed timed out. Press Rescan in a minute."
          : message || universeError;
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    }
    if (!universe) {
      if (signal.aborted) return false;
      setPhase("error");
      setError(universeError);
      return false;
    }
    if (signal.aborted) return false;
    setSession(universe.session);
    if (universe.benchmark.length > 0) benchmarkRef.current = universe.benchmark;
    if (universe.kmi.length > 0) kmiRef.current = new Set(universe.kmi);
    const floor = settingsRef.current;
    floorRef.current = { minAvgVolume: floor.minAvgVolume, minPrice: floor.minPrice };
    const seeded = new Set(seed.map((item) => item.symbol));
    const queue = universe.items.filter((item) => item.avgVolume >= floor.minAvgVolume && item.price >= floor.minPrice && !seeded.has(item.symbol));
    const items: CachedItem[] = [...seed];
    const total = queue.length + seed.length;
    if (total === 0) {
      setStats(EMPTY_STATS);
      setCachedNote("No names clear the volume and price floors. Lower them in Settings.");
      setPhase("ready");
      return false;
    }
    let done = seed.length;
    let failed = 0;
    let history = 0;
    let illiquid = 0;
    let flatCount = 0;
    let cursor = 0;
    const accRows = new Map<string, ScanRow>();
    const accCharts = new Map<string, ChartModel>();
    const accSkips: Record<string, string> = {};
    const missReason = new Map<string, string>();
    if (fillOnly && queue.length > 0) {
      setMisses(queue.map((item) => ({ symbol: item.symbol, name: item.name, error: "Market data returned no daily bars." })));
      setCachedNote(gapNote(queue.length));
    }
    const regime = marketRegimeOf(universe.benchmark, universe.session);
    setStats({ ...EMPTY_STATS, universe: total, done });
    setProgressLabel(
      seed.length > 0 ? `Fetching ${queue.length} shares that did not load · ${seed.length} / ${total}` : `Reading daily history · 0 / ${total}`,
    );
    const started = Date.now();

    const absorb = (fresh: CachedItem[], doneCount: number, failedCount: number) => {
      for (const item of fresh) {
        if (item.bars.length === 0) {
          accSkips[item.symbol] = "No daily history returned.";
          continue;
        }
        delete accSkips[item.symbol];
        const evaluated = evaluateSymbol(item, item.bars, settingsRef.current, universe.session, universe.benchmark, kmiRef.current, { marketRegime: regime });
        if (evaluated.row && evaluated.chart) {
          accRows.set(item.symbol, evaluated.row);
          accCharts.set(item.symbol, evaluated.chart);
        } else if (evaluated.skip) {
          accSkips[item.symbol] = evaluated.skip;
          if (evaluated.skip.startsWith("Only") || evaluated.skip.startsWith("Needs")) history += 1;
          else if (evaluated.skip.startsWith("Illiquid")) illiquid += 1;
          else flatCount += 1;
        }
      }
      const list = [...accRows.values()];
      annotateRanks(list);
      list.sort(byDesk);
      chartsRef.current = accCharts;
      seriesRef.current = items;
      setRows(list);
      setSkips({ ...accSkips });
      setStats({
        universe: total,
        done: doneCount,
        history,
        illiquid,
        flat: flatCount,
        failed: failedCount,
      });
    };

    if (seed.length > 0) absorb(seed, done, 0);

    const worker = async () => {
      while (!signal.aborted) {
        const start = cursor;
        if (start >= queue.length) return;
        cursor = start + BATCH;
        const chunk = queue.slice(start, cursor);
        const fresh: CachedItem[] = [];
        let result: Awaited<ReturnType<typeof getEodBatch>> | null = null;
        let batchError = "";
        for (let attempt = 0; attempt < 2 && !result; attempt++) {
          try {
            result = await getEodBatch({ data: { symbols: chunk.map((item) => item.symbol) } });
          } catch (err) {
            batchError = err instanceof Error ? err.message : "The data feed did not answer.";
            if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 1500));
          }
        }
        if (signal.aborted) return;
        if (!result) {
          failed += chunk.length;
          if (/503|busy|unavailable|timeout|aborted/i.test(batchError)) {
            setError("The data feed is busy right now. The scan will keep going, and you can press Rescan for the names it missed.");
          }
          for (const item of chunk) {
            missReason.set(item.symbol, batchError || "The data feed did not answer.");
            const cached: CachedItem = { symbol: item.symbol, name: item.name, sector: item.sector, bars: [] };
            items.push(cached);
            fresh.push(cached);
          }
        } else {
          const meta = new Map(chunk.map((item) => [item.symbol, item]));
          for (const quote of result.quotes) {
            const row = meta.get(quote.symbol);
            if (!row) continue;
            if (quote.bars.length === 0) {
              failed += 1;
              missReason.set(quote.symbol, quote.error || "Market data returned no daily bars.");
            } else missReason.delete(quote.symbol);
            const cached: CachedItem = {
              symbol: quote.symbol,
              name: row.name,
              sector: row.sector,
              bars: quote.bars as Bar[],
            };
            items.push(cached);
            fresh.push(cached);
          }
          const got = new Set(fresh.map((item) => item.symbol));
          for (const item of chunk) {
            if (got.has(item.symbol)) continue;
            failed += 1;
            missReason.set(item.symbol, "The data feed did not answer.");
            const cached: CachedItem = { symbol: item.symbol, name: item.name, sector: item.sector, bars: [] };
            items.push(cached);
            fresh.push(cached);
          }
        }
        done += chunk.length;
        if (signal.aborted) return;
        const last = chunk[chunk.length - 1]?.symbol ?? "";
        const secsLeft = done > 0 ? Math.max(0, Math.round(((total - done) * (Date.now() - started)) / done / 1000)) : 0;
        const remain = secsLeft >= 90 ? ` · ~${Math.ceil(secsLeft / 60)} min left` : secsLeft > 20 ? ` · ~${secsLeft}s left` : "";
        setProgressLabel(`${last} · ${done} / ${total}${remain}`);
        absorb(fresh, done, failed);
      }
    };

    await Promise.all([worker(), worker()]);
    if (signal.aborted) return false;

    const missingItems = () => items.filter((item) => item.bars.length === 0);
    let pending = missingItems();
    for (let round = 0; round < 2 && pending.length > 0; round++) {
      const before = pending.length;
      setProgressLabel(`Checking ${pending.length} shares with no history`);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      if (signal.aborted) return false;
      for (let i = 0; i < pending.length; i += BATCH) {
        if (signal.aborted) return false;
        const chunk = pending.slice(i, i + BATCH);
        let result: Awaited<ReturnType<typeof getEodBatch>> | null = null;
        try {
          result = await getEodBatch({ data: { symbols: chunk.map((item) => item.symbol) } });
        } catch {
          result = null;
        }
        if (!result) continue;
        const fresh: CachedItem[] = [];
        for (const quote of result.quotes) {
          if (quote.bars.length === 0) {
            const prev = items.find((item) => item.symbol === quote.symbol);
            if (prev) missReason.set(quote.symbol, quote.error || "Market data returned no daily bars.");
            continue;
          }
          missReason.delete(quote.symbol);
          const prev = items.find((item) => item.symbol === quote.symbol);
          if (!prev) continue;
          const cached: CachedItem = { symbol: prev.symbol, name: prev.name, sector: prev.sector, bars: quote.bars as Bar[] };
          const idx = items.findIndex((item) => item.symbol === quote.symbol);
          if (idx >= 0) items[idx] = cached;
          fresh.push(cached);
        }
        if (fresh.length === 0) continue;
        failed = missingItems().length;
        absorb(fresh, done, failed);
      }
      pending = missingItems();
      if (pending.length >= before) break;
    }
    failed = missingItems().length;
    absorb([], total, failed);
    if (signal.aborted) return false;
    const asOfDate = dominantDate(items, universe.session);
    setAsOf(asOfDate);
    const kept = items.filter((item) => item.bars.length > 0);
    const gap = total - kept.length;
    const missList: MissedShare[] = items
      .filter((item) => item.bars.length === 0)
      .map((item) => ({ symbol: item.symbol, name: item.name, error: missReason.get(item.symbol) || "Market data returned no daily bars." }))
      .sort((a, b) => a.symbol.localeCompare(b.symbol));
    setMisses(gap > 0 ? missList : []);
    if (accRows.size === 0 && failed >= total) {
      setPhase("error");
      setError("The market data feed did not return daily history. Use Rescan in a minute.");
      return false;
    }
    const covered = scanCovered(kept.length, total);
    finishedWindowRef.current = windowId;
    if (covered) markScanWindow(windowId);
    else markScanWindow("");
    let stored = false;
    let note = "";
    if (kept.length >= 15) {
      try {
        await writeSnapshot({ v: 2, session: universe.session, asOf: asOfDate, universe: total, done: total, items: kept, misses: missList });
        stored = true;
      } catch {
        note = "Scan finished. This browser could not store the cache.";
      }
    }
    if (!note && !covered && gap > 0) note = gapNote(gap);
    if (note) setCachedNote(note);
    else if (gap === 0) setCachedNote("");
    savedSessionRef.current = universe.session;
    setPhase("ready");
    return stored;
  };

  useEffect(() => {
    const syncDue = () => setScanDue(scanWindowOpen());
    syncDue();
    const tick = window.setInterval(syncDue, 30_000);
    const stored = loadSettings();
    setSettings(stored);
    settingsRef.current = stored;
    const ac = new AbortController();
    abortRef.current = ac;
    void (async () => {
      const snap = await readSnapshot();
      if (ac.signal.aborted) return;
      const saved = snap?.items.filter((item) => item.bars.length > 0) ?? [];
      if (snap && saved.length >= 15) {
        setSession(snap.session);
        sessionRef.current = snap.session;
        savedSessionRef.current = snap.session;
        setAsOf(snap.asOf || snap.session);
        floorRef.current = {
          minAvgVolume: settingsRef.current.minAvgVolume,
          minPrice: settingsRef.current.minPrice,
        };
        const universeCount = snap.universe && snap.universe > 0 ? snap.universe : saved.length;
        const covered = scanCovered(saved.length, universeCount);
        const counts = { universe: universeCount, done: snap.done && snap.done > 0 ? snap.done : saved.length };
        const gap = Math.max(0, universeCount - saved.length);
        publish(saved, settingsRef.current, snap.session, benchmarkRef.current, counts);
        setMisses(snap.misses ?? []);
        setCachedNote(
          snap.session === confirmedSessionDate()
            ? covered
              ? "Saved scan for this session."
              : gapNote(gap)
            : "Showing the last saved scan.",
        );
        if (snap.session === confirmedSessionDate() && !covered) {
          markScanWindow("");
          fillOnlyRef.current = true;
        } else if (snap.session !== confirmedSessionDate() && windowMark() === scanWindowDate()) markScanWindow("");
        void getBenchmark()
          .then((bench) => {
            if (ac.signal.aborted || scanLockRef.current || phaseRef.current === "scanning") return;
            if (bench.kmi.length > 0) kmiRef.current = new Set(bench.kmi);
            const current = seriesRef.current.length >= saved.length ? seriesRef.current : saved;
            if (bench.bars.length > 0) publish(current, settingsRef.current, snap.session, bench.bars, counts);
          })
          .catch(() => undefined);
      }
      if (ac.signal.aborted) return;
      const haveToday = Boolean(snap && snap.session === confirmedSessionDate() && scanCovered(saved.length, snap.universe ?? saved.length));
      if (!haveToday && scanWindowOpen()) kickRef.current();
    })();
    return () => {
      window.clearInterval(tick);
      ac.abort();
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      kickRef.current();
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    let stop = false;
    const pull = () => {
      void getIndexTape()
        .then((next) => {
          if (!stop) setTape(next);
        })
        .catch(() => undefined);
    };
    pull();
    const id = window.setInterval(pull, 60_000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, []);

  useEffect(() => {
    if (tab !== "scan") return;
    let stop = false;
    void getUniverse()
      .then((universe) => {
        if (stop) return;
        const next = new Map<string, string>();
        for (const item of universe.items) if (item.logo) next.set(item.symbol, item.logo);
        setLogos(next);
      })
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [tab]);

  useEffect(() => {
    const items = liveBoard?.items;
    if (!items || items.length === 0) return;
    const next = new Map<string, string>();
    const fresh: PsxAlert[] = [];
    const now = new Date();
    const date = karachiStamp(now).ymd;
    const time = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
    for (const item of items) {
      const side = circuitSide(item) ?? "none";
      next.set(item.symbol, side);
      const prev = circuitSeen.current?.get(item.symbol) ?? "none";
      if (circuitSeen.current && side !== "none" && side !== prev) {
        fresh.push({
          date,
          time,
          symbol: item.symbol,
          name: item.name,
          title: side === "cap" ? `Upper cap at ${formatPx(item.price)}` : `Lower lock at ${formatPx(item.price)}`,
          kind: "other",
          pdf: null,
          image: null,
        });
      }
    }
    circuitSeen.current = next;
    if (fresh.length > 0) setCircuitNotes(fresh);
  }, [liveBoard]);

  useEffect(() => {
    if (!["live", "top", "intraday", "rsi", "setup", "abcd", "elder", "price", "scan"].includes(tab)) return;
    let stop = false;
    const pull = () => {
      if ((liveBoardRef.current?.items.length ?? 0) === 0) setLiveBusy(true);
      void getLiveBoard()
        .then((next) => {
          if (stop) return;
          setLiveBoard(next);
          setLiveError(null);
        })
        .catch((err: unknown) => {
          if (!stop) setLiveError(err instanceof Error ? err.message : "Live prices did not load.");
        })
        .finally(() => {
          if (!stop) setLiveBusy(false);
        });
    };
    pull();
    const id = window.setInterval(pull, 60_000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, [tab]);

  const startScan = (force: boolean) => {
    if (phaseRef.current === "scanning" || scanLockRef.current) return;
    if (!force) {
      setScanDue(scanWindowOpen());
      if (seriesRef.current.length > 0) publish(seriesRef.current, settingsRef.current, sessionRef.current);
      return;
    }
    kickRef.current(true);
  };

  const applySettings = (next: Settings) => {
    const clean = sanitizeSettings(next);
    setSettings(clean);
    settingsRef.current = clean;
    saveSettings(clean);
    setSettingsOpen(false);
    const looser =
      clean.minAvgVolume + 1e-6 < floorRef.current.minAvgVolume || clean.minPrice + 1e-6 < floorRef.current.minPrice;
    if (looser) {
      startScan(true);
      return;
    }
    if (seriesRef.current.length > 0) publish(seriesRef.current, clean, sessionRef.current);
  };

  const toggleLongOnly = () => {
    const next = { ...settingsRef.current, longOnly: !settingsRef.current.longOnly };
    setSettings(next);
    settingsRef.current = next;
    saveSettings(next);
    setFilters((current) => (next.longOnly && current.bias === "SHORT" ? { ...current, bias: "ALL" } : current));
  };

  const sectors = useMemo(() => {
    const set = new Set<string>();
    for (const row of rows) if (row.sector) set.add(row.sector);
    for (const item of liveBoard?.items ?? []) if (item.sector) set.add(item.sector);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [rows, liveBoard]);

  const shown = useMemo(() => {
    const query = filters.query.trim().toLowerCase();
    const minRank = filters.grade === "ALL" ? 0 : GRADE_RANK[filters.grade];
    const filtered = rows.filter((row) => {
      if (settings.longOnly && row.bias === "SHORT") return false;
      if (filters.bias !== "ALL" && row.bias !== filters.bias) return false;
      if (shownScore(row, scoreModel) < filters.minScore) return false;
      if (GRADE_RANK[shownGrade(row, scoreModel)] < minRank) return false;
      if (filters.sector !== "ALL" && row.sector !== filters.sector) return false;
      if (filters.nearDemand && !row.nearDemand) return false;
      if (filters.baseBreakout && !(row.bias === "SHORT" ? row.baseBreakdown : row.baseBreakout)) return false;
      if (filters.nearLiquidity && (row.liquidityDist == null || row.liquidityDist > 1.5)) return false;
      if (filters.volumeExpansion && (row.volMultiple == null || row.volMultiple < 1.5)) return false;
      if (filters.nearHigh52 && (row.distHigh52 == null || row.distHigh52 > 3)) return false;
      if (filters.trending && (row.adx == null || row.adx < 25)) return false;
      if (filters.beatingIndex && (row.rs20 == null || row.rs20 <= 0)) return false;
      if (filters.kmiOnly && !row.kmi) return false;
      if (filters.actionableOnly && !isActionable(row)) return false;
      if (settings.minAvgVolume > 0 && row.avgVolume20 < settings.minAvgVolume) return false;
      if (settings.minPrice > 0 && row.close < settings.minPrice) return false;
      if (query && !`${row.symbol} ${row.name}`.toLowerCase().includes(query)) return false;
      return true;
    });
    return filtered.sort((a, b) => compareRows(a, b, sort.key, sort.dir, scoreModel));
  }, [rows, filters, settings, sort, scoreModel]);

  const selectedRow = rows.find((row) => row.symbol === selected) ?? null;
  const selectedChart = selectedRow ? (chartsRef.current.get(selectedRow.symbol) ?? null) : null;
  const exact = filters.query.trim().toUpperCase();
  const exactSkip = shown.length === 0 && exact ? skips[exact] : undefined;
  const gradeA = rows.filter((row) => shownGrade(row, scoreModel) === "A" && !(settings.longOnly && row.bias === "SHORT")).length;
  const actionableCount = rows.filter((row) => isActionable(row)).length;
  const pct = stats.universe > 0 ? Math.min(100, Math.round((stats.done / stats.universe) * 100)) : phase === "scanning" ? 8 : 0;

  const activeFilters =
    (filters.query ? 1 : 0) +
    (filters.bias !== "ALL" ? 1 : 0) +
    (filters.minScore > 0 ? 1 : 0) +
    (filters.grade !== "ALL" ? 1 : 0) +
    (filters.nearDemand ? 1 : 0) +
    (filters.baseBreakout ? 1 : 0) +
    (filters.nearLiquidity ? 1 : 0) +
    (filters.volumeExpansion ? 1 : 0) +
    (filters.nearHigh52 ? 1 : 0) +
    (filters.trending ? 1 : 0) +
    (filters.beatingIndex ? 1 : 0) +
    (filters.kmiOnly ? 1 : 0) +
    (filters.actionableOnly ? 1 : 0) +
    (settings.longOnly ? 1 : 0);


  const barsFor = (symbol: string): Bar[] | null => {
    const names = [symbol, symbol.endsWith("XD") ? symbol.slice(0, -2) : `${symbol}XD`];
    const hit = seriesRef.current.find((item) => names.includes(item.symbol) && item.bars.length >= 30);
    if (hit) return hit.bars;
    for (const name of names) {
      const chart = chartsRef.current.get(name);
      if (chart && chart.bars.length >= 30) return chart.bars;
    }
    return null;
  };

  const ensureBars = async (symbol: string): Promise<Bar[]> => {
    const cached = barsFor(symbol);
    if (cached) return cached;
    const result = await getEodBatch({ data: { symbols: [symbol] } });
    const bars = (result.quotes[0]?.bars ?? []) as Bar[];
    if (bars.length > 0) {
      const existing = seriesRef.current.find((item) => item.symbol === symbol);
      if (existing) existing.bars = bars;
      else seriesRef.current = [...seriesRef.current, { symbol, name: symbol, sector: "", bars }];
    }
    return bars;
  };

  const showRsi = (symbol: string) => {
    const next = symbol.trim().toUpperCase();
    if (!next) return;
    setActiveSymbol(next);
    setRsiSymbol(next);
    setRsiHome((value) => value + 1);
    setTab("rsi");
  };

  const showZone = (symbol: string) => {
    const next = symbol.trim().toUpperCase();
    if (!next) return;
    setActiveSymbol(next);
    setSetupSymbol(next);
    setSetupHome((value) => value + 1);
    setTab("setup");
  };

  const showAbcd = (symbol: string) => {
    const next = symbol.trim().toUpperCase();
    if (!next) return;
    setActiveSymbol(next);
    setAbcdSymbol(next);
    setAbcdHome((value) => value + 1);
    setTab("abcd");
  };

  const showElder = (symbol: string) => {
    const next = symbol.trim().toUpperCase();
    if (!next) return;
    setActiveSymbol(next);
    setElderSymbol(next);
    setElderHome((value) => value + 1);
    setTab("elder");
  };

  const showPrice = (symbol: string) => {
    const next = symbol.trim().toUpperCase();
    if (!next) return;
    setActiveSymbol(next);
    setPriceSymbol(next);
    setPriceHome((value) => value + 1);
    setTab("price");
  };

  const showDesk = (symbol: string) => {
    const next = symbol.trim().toUpperCase();
    if (!next) return;
    setActiveSymbol(next);
    setDeskFocus(next);
    setDeskSymbol(next);
    setDeskHome((value) => value + 1);
    setLiveView("desk");
    setLiveSymbol(null);
    setFilters((current) => ({ ...current, query: "" }));
    setTab("live");
  };

  const showScan = (symbol: string) => {
    const next = symbol.trim().toUpperCase();
    if (next) setActiveSymbol(next);
    setSelected(next || null);
    setTab("scan");
  };

  const linkedSymbol = () => {
    const current =
      tab === "scan" ? selected
      : tab === "rsi" ? rsiSymbol
      : tab === "setup" ? setupSymbol
      : tab === "abcd" ? abcdSymbol
      : tab === "elder" ? elderSymbol
      : tab === "price" ? priceSymbol
      : tab === "live" ? liveSymbol || deskSymbol || deskFocus || intradaySymbol
      : "";
    return (current || activeSymbol || selected || rsiSymbol || setupSymbol || abcdSymbol || elderSymbol || priceSymbol || "").trim().toUpperCase();
  };

  const searchFields = () => (
    <>
      <input
        aria-label="Symbol or name"
        className={`h-9 shrink-0 bg-surface px-2 text-sm text-fg ${tab === "live" ? "w-36 sm:w-52" : "w-16 sm:w-28"}`}
        value={filters.query}
        placeholder="Search"
        onMouseDown={() => {
          setLiveSymbol(null);
          setSelected(null);
        }}
        onFocus={() => {
          setLiveSymbol(null);
          setSelected(null);
        }}
        onChange={(event) => setFilters({ ...filters, query: event.target.value })}
      />
      <select
        aria-label="Sector"
        className={`field-sector h-9 shrink-0 px-2 text-xs font-semibold ${tab === "live" ? "max-w-[9.5rem] sm:max-w-none sm:px-3 sm:text-sm" : "max-w-[7.25rem]"}`}
        value={filters.sector}
        onChange={(event) => setFilters({ ...filters, sector: event.target.value })}
      >
        <option value="ALL">All sectors</option>
        {sectors.map((sector) => (
          <option key={sector} value={sector}>
            {sector}
          </option>
        ))}
      </select>
      {tab === "scan" ? (
        <span className="score-switch" role="group" aria-label="Score model">
          <button type="button" className={scoreModel === "v1" ? "is-on" : ""} aria-pressed={scoreModel === "v1"} onClick={() => setScoreModel("v1")}>V1</button>
          <button type="button" className={scoreModel === "v2" ? "is-on" : ""} aria-pressed={scoreModel === "v2"} onClick={() => setScoreModel("v2")}>V2</button>
        </span>
      ) : null}
    </>
  );

  const pickTab = (id: "live" | "scan" | "fundamentals" | "portfolio" | "report" | "top" | "alerts") => {
    setMoreOpen(false);
    setToolMenuOpen(false);
    setTab(id);
    if (id === "live") {
      setLiveView("board");
      setLiveSymbol(null);
      setSelected(null);
      setDeskFocus(null);
      setDeskSymbol(null);
      setIntradaySymbol(null);
      setFilters((current) => ({ ...current, query: "" }));
    }
    if (id === "scan") {
      setSelected(null);
      setLiveSymbol(null);
      setFilters((current) => ({ ...current, query: "" }));
    }
    if (id === "top") {
      setSelected(null);
      setFilters((current) => ({ ...current, query: "" }));
    }
  };
  const tabOn = (id: string) =>
    id === "live" ? tab === "live" || tab === "price" : id === "scan" ? tab === "scan" || tab === "rsi" || tab === "setup" || tab === "elder" || tab === "abcd" : tab === id;
  const tabButton = (id: "live" | "scan" | "fundamentals" | "portfolio" | "report" | "top" | "alerts", label: string) => (
    <button
      key={id}
      type="button"
      className={`${sideBtn} ${tabOn(id) ? "btn-primary" : "btn-ghost"}`}
      aria-pressed={tab === id}
      aria-label={label}
      title={label}
      onClick={() => pickTab(id)}
    >
      <TabMark id={id} line className="size-5 shrink-0" />
      <span className="rail-label">{label}</span>
    </button>
  );
  const moreOn = tab === "fundamentals" || tab === "report" || tab === "alerts";

  return (
    <div className="app-frame bg-bg text-fg">
      <div className="app-scroll">
      <ShellBanner tape={tape.items} quotes={liveBoard?.items ?? []} theme={theme} />
      <div className="m-indices" aria-label="KSE-100, KSE-30 and KMI-30">
        <IndexCards items={tape.items} />
      </div>
      <div className="app-body">
      <aside className="app-rail flex w-[8.5rem] shrink-0 flex-col gap-2 overflow-y-auto border-r px-2 py-2 sm:w-52">
        <KarachiClock />
        <div className="rail-indices">
          <IndexCards items={tape.items} />
        </div>
        <nav className="rail-tabs rail-tabs-desk">
          {([
            ["live", "Live"],
            ["scan", "Scanner"],
            ["fundamentals", "Fundamentals"],
            ["portfolio", "Portfolio"],
            ["report", "Report"],
            ["top", "Top 10"],
            ["alerts", "PSX Alerts"],
          ] as const).map(([id, label]) => tabButton(id, label))}
        </nav>
        <nav className="rail-tabs rail-tabs-mobile" aria-label="Primary">
          {([
            ["live", "Live"],
            ["scan", "Scanner"],
            ["portfolio", "Portfolio"],
            ["top", "Top 10"],
          ] as const).map(([id, label]) => tabButton(id, label))}
          <button
            type="button"
            className={`${sideBtn} rail-more ${moreOn ? "btn-primary" : "btn-ghost"}`}
            aria-expanded={moreOpen}
            aria-haspopup="true"
            aria-label="More"
            title="More"
            onClick={() => setMoreOpen((open) => !open)}
          >
            <TabMark id="more" line className="size-5 shrink-0" />
            <span className="rail-label">More</span>
          </button>
          <div className={`rail-secondary${moreOpen ? " is-open" : ""}`}>
            {([
              ["fundamentals", "Fundamentals"],
              ["report", "Report"],
              ["alerts", "PSX Alerts"],
            ] as const).map(([id, label]) => tabButton(id, label))}
            <ThemeSwitch theme={theme} onChange={setTheme} />
          </div>
        </nav>
        {tab !== "scan" ? <div className="rail-bell">
          <AlertNotice rail notices={circuitNotes} onOpen={() => setTab("alerts")} />
        </div> : null}
        <ThemeSwitch theme={theme} onChange={setTheme} />
      </aside>
      <div className="app-stage">
        <h1 className="rail-page-title">{sectionCopy(tab === "live" ? liveView : tab)[0]}</h1>
        {tab === "scan" || tab === "fundamentals" || tab === "portfolio" || tab === "report" || tab === "top" || tab === "alerts" || (tab === "live" && liveView === "board") ? null : (
          <TabBanner tab={tab === "live" ? liveView : tab} />
        )}
        {tab === "live" || tab === "scan" || tab === "rsi" || tab === "setup" || tab === "elder" || tab === "abcd" || tab === "price" ? (
        <header className="tool-row shrink-0 px-3 py-1.5 sm:px-4">
          <div className="tool-shell">
          <div className="tool-line">
            {tab === "live" || tab === "price" ? (
              <div className="seg" role="group" aria-label="Live">
              <button type="button" className={`${topBtn} shrink-0 ${tab === "live" && liveView === "board" && !liveSymbol ? "btn-primary" : "btn-secondary"}`} aria-pressed={tab === "live" && liveView === "board"} onClick={() => { setTab("live"); setLiveView("board"); setLiveSymbol(null); setFilters((current) => ({ ...current, query: "" })); }}>
                Live
              </button>
              <button type="button" className={`${topBtn} shrink-0 px-2 ${tab === "price" ? "btn-primary" : "btn-secondary"}`} onClick={() => {
                if (tab === "price") {
                  setPriceSymbol("");
                  setPriceHome((value) => value + 1);
                  setFilters((current) => ({ ...current, query: "" }));
                  return;
                }
                const symbol = linkedSymbol();
                setFilters((current) => ({ ...current, query: "" }));
                if (symbol) showPrice(symbol);
                else {
                  setPriceSymbol("");
                  setPriceHome((value) => value + 1);
                  setTab("price");
                }
              }}>
                Price
              </button>
              </div>
            ) : (
              <>
              <div className="seg scan-switch m-hide" role="group" aria-label="Views">
                <button type="button" className={`${topBtn} shrink-0 px-2 ${tab === "scan" && !selected ? "btn-primary" : "btn-secondary"}`} onClick={() => {
                  setSelected(null);
                  setFilters((current) => ({ ...current, query: "" }));
                  setTab("scan");
                }}>
                  Scanner
                </button>
              </div>
              <div className="seg seg-fields" role="group" aria-label="Filters">
                {searchFields()}
                <button type="button" className={`${topBtn} m-hide shrink-0 btn-secondary`} onClick={() => setFiltersOpen(true)}>
                  Filters
                </button>
                <button
                  type="button"
                  className={`${topBtn} m-hide shrink-0 ${filters.actionableOnly ? "btn-primary" : "btn-secondary"}`}
                  aria-pressed={filters.actionableOnly}
                  title={showRiskLimit("No blockers, stop inside one circuit, TP2 at least 2R, entry not far or late.")}
                  onClick={() => setFilters((current) => ({ ...current, actionableOnly: !current.actionableOnly }))}
                >
                  Actionable
                </button>
              </div>
              <div className="seg scan-switch m-hide" role="group" aria-label="Views">
                <button type="button" className={`${topBtn} shrink-0 px-2 ${tab === "elder" ? "btn-primary" : "btn-secondary"}`} onClick={() => {
                  if (tab === "elder") {
                    setElderSymbol("");
                    setElderHome((value) => value + 1);
                    setFilters((current) => ({ ...current, query: "" }));
                    return;
                  }
                  const symbol = linkedSymbol();
                  setFilters((current) => ({ ...current, query: "" }));
                  if (symbol) showElder(symbol);
                  else {
                    setElderSymbol("");
                    setElderHome((value) => value + 1);
                    setTab("elder");
                  }
                }}>
                  Elder
                </button>
                <button
                  type="button"
                  className={`${topBtn} shrink-0 px-2 ${tab === "rsi" ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => {
                    if (tab === "rsi") {
                      setRsiSymbol("");
                      setRsiHome((value) => value + 1);
                      setFilters((current) => ({ ...current, query: "" }));
                      return;
                    }
                    const symbol = linkedSymbol();
                    setFilters((current) => ({ ...current, query: "" }));
                    if (symbol) showRsi(symbol);
                    else {
                      setRsiSymbol("");
                      setRsiHome((value) => value + 1);
                      setTab("rsi");
                    }
                  }}
                >
                  RSI chart
                </button>
                <button
                  type="button"
                  className={`${topBtn} shrink-0 px-2 ${tab === "setup" ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => {
                    if (tab === "setup") {
                      setSetupSymbol("");
                      setSetupHome((value) => value + 1);
                      setFilters((current) => ({ ...current, query: "" }));
                      return;
                    }
                    const symbol = linkedSymbol();
                    setFilters((current) => ({ ...current, query: "" }));
                    if (symbol) showZone(symbol);
                    else {
                      setSetupSymbol("");
                      setSetupHome((value) => value + 1);
                      setTab("setup");
                    }
                  }}
                >
                  Demand zone
                </button>
                <button
                  type="button"
                  className={`${topBtn} shrink-0 px-2 ${tab === "abcd" ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => {
                    if (tab === "abcd") {
                      setAbcdSymbol("");
                      setAbcdHome((value) => value + 1);
                      setFilters((current) => ({ ...current, query: "" }));
                      return;
                    }
                    const symbol = linkedSymbol();
                    setFilters((current) => ({ ...current, query: "" }));
                    if (symbol) showAbcd(symbol);
                    else {
                      setAbcdSymbol("");
                      setAbcdHome((value) => value + 1);
                      setTab("abcd");
                    }
                  }}
                >
                  ABCD
                </button>
                <button
                  type="button"
                  className={`${topBtn} shrink-0 px-2 ${checklistOpen ? "btn-primary" : "btn-secondary"}`}
                  aria-pressed={checklistOpen}
                  title="How Score V1 and Score V2 are counted."
                  onClick={() => setChecklistOpen((open) => !open)}
                >
                  Checklist
                </button>
              </div>
              </>
            )}
            {tab === "live" || tab === "price" ? (
            <div className="seg seg-fields" role="group" aria-label="Filters">
              {searchFields()}
            </div>
            ) : null}
            {tab === "live" || tab === "price" ? (
              <div className="m-hide live-chips">
                {(
                  [
                    ["Views", [["desk", "Swing desk"], ["intraday", "Intraday"], ["heat", "Heatmap"]]],
                    ["Movers", [["gainer", "Gainers"], ["loser", "Losers"], ["points", "Contributor"]]],
                    ["Reports", [["wrap", "Market wrap"], ["week", "Weekly"]]],
                    ["Flows", [["fipi", "FIPI / LIPI"]]],
                  ] as const
                ).map(([group, items]) => (
                  <div key={group} className="chip-group seg shrink-0" role="group" aria-label={group}>
                    {items.map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className={`${topBtn} shrink-0 ${liveView === id ? "btn-primary" : "btn-secondary"}`}
                        aria-pressed={liveView === id}
                        onClick={() => {
                          setTab("live");
                          setLiveSymbol(null);
                          setFilters((current) => ({ ...current, query: "" }));
                          if (id === "desk") {
                            setDeskFocus(null);
                            setDeskSymbol(null);
                            setDeskHome((value) => value + 1);
                          }
                          if (id === "intraday") setIntradaySymbol(null);
                          setLiveView(id);
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            ) : (
              <div className="tool-actions m-hide">
                <button
                  type="button"
                  className={`${topBtn} btn-primary shrink-0 gap-1.5`}
                  onClick={() => startScan(true)}
                  disabled={phase === "scanning"}
                >
                  <RefreshCw className={`size-3.5 shrink-0 ${phase === "scanning" ? "animate-spin" : ""}`} aria-hidden="true" />
                  Rescan
                </button>
                <button
                  type="button"
                  className={`${topBtn} btn-secondary shrink-0 gap-1.5`}
                  onClick={() => downloadCsv(`psx-swing-${asOf}.csv`, rowsToCsv(shown))}
                  disabled={shown.length === 0}
                >
                  <Download className="size-3.5 shrink-0" aria-hidden="true" />
                  CSV
                </button>
                <span className="shrink-0 text-xs text-muted">
                  {phase === "scanning"
                    ? progressLabel
                    : `Loaded ${Math.max(0, stats.universe - stats.failed)} of ${stats.universe}${stats.failed > 0 ? ` · ${stats.failed} not loaded` : ""} · ${formatSession(asOf)}${rows[0]?.marketRegime ? ` · ${rows[0].marketRegime} tape` : ""}`}
                </span>
              </div>
            )}
            <div className={`tool-fold${toolMenuOpen ? " is-open" : ""}`}>
              <button
                type="button"
                className={`${topBtn} tool-dots ${tab === "live" || tab === "price" ? (tab === "price" || liveView === "board" ? "btn-secondary" : "btn-primary") : tab === "scan" ? "btn-secondary" : "btn-primary"}`}
                aria-label="More tabs"
                aria-expanded={toolMenuOpen}
                onClick={() => setToolMenuOpen((open) => !open)}
              >
                <TabMark id="more" line className="size-4" />
              </button>
              <div className="tool-fold-list" onClick={() => setToolMenuOpen(false)}>
                {tab === "live" || tab === "price" ? (
                  (
                    [
                      ["Views", [["desk", "Swing desk"], ["intraday", "Intraday"], ["heat", "Heatmap"]]],
                      ["Movers", [["gainer", "Gainers"], ["loser", "Losers"], ["points", "Contributor"]]],
                      ["Reports", [["wrap", "Market wrap"], ["week", "Weekly"]]],
                      ["Flows", [["fipi", "FIPI / LIPI"]]],
                    ] as const
                  ).map(([group, items]) => (
                    <div key={group} className="fold-group">
                      <p className="fold-label">{group}</p>
                      {items.map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          className={`${topBtn} ${liveView === id ? "btn-primary" : "btn-secondary"}`}
                          aria-pressed={liveView === id}
                          onClick={() => {
                            setTab("live");
                            setLiveSymbol(null);
                            setFilters((current) => ({ ...current, query: "" }));
                            if (id === "desk") {
                              setDeskFocus(null);
                              setDeskSymbol(null);
                              setDeskHome((value) => value + 1);
                            }
                            if (id === "intraday") setIntradaySymbol(null);
                            setLiveView(id);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  ))
                ) : (
                  <>
                    <div className="fold-group">
                      <p className="fold-label">Views</p>
                      {(
                        [
                          ["scan", "Scanner"],
                          ["elder", "Elder"],
                          ["rsi", "RSI chart"],
                          ["setup", "Demand zone"],
                          ["abcd", "ABCD"],
                        ] as const
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          className={`${topBtn} ${tab === id && (id !== "scan" || !selected) ? "btn-primary" : "btn-secondary"}`}
                          onClick={() => {
                            if (id === "scan") {
                              setSelected(null);
                              setFilters((current) => ({ ...current, query: "" }));
                              setTab("scan");
                              return;
                            }
                            if (tab === id) {
                              setFilters((current) => ({ ...current, query: "" }));
                              if (id === "elder") {
                                setElderSymbol("");
                                setElderHome((value) => value + 1);
                              }
                              if (id === "rsi") {
                                setRsiSymbol("");
                                setRsiHome((value) => value + 1);
                              }
                              if (id === "setup") {
                                setSetupSymbol("");
                                setSetupHome((value) => value + 1);
                              }
                              if (id === "abcd") {
                                setAbcdSymbol("");
                                setAbcdHome((value) => value + 1);
                              }
                              return;
                            }
                            const symbol = linkedSymbol();
                            setFilters((current) => ({ ...current, query: "" }));
                            if (id === "elder") symbol ? showElder(symbol) : (setElderSymbol(""), setElderHome((value) => value + 1), setTab("elder"));
                            if (id === "rsi") symbol ? showRsi(symbol) : (setRsiSymbol(""), setRsiHome((value) => value + 1), setTab("rsi"));
                            if (id === "setup") symbol ? showZone(symbol) : (setSetupSymbol(""), setSetupHome((value) => value + 1), setTab("setup"));
                            if (id === "abcd") symbol ? showAbcd(symbol) : (setAbcdSymbol(""), setAbcdHome((value) => value + 1), setTab("abcd"));
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className="fold-group">
                      <p className="fold-label">Tools</p>
                      <button type="button" className={`${topBtn} btn-secondary`} onClick={() => setFiltersOpen(true)}>
                        Filters
                      </button>
                      <button
                        type="button"
                        className={`${topBtn} ${filters.actionableOnly ? "btn-primary" : "btn-secondary"}`}
                        aria-pressed={filters.actionableOnly}
                        onClick={() => setFilters((current) => ({ ...current, actionableOnly: !current.actionableOnly }))}
                      >
                        Actionable
                      </button>
                      <button
                        type="button"
                        className={`${topBtn} ${checklistOpen ? "btn-primary" : "btn-secondary"}`}
                        aria-pressed={checklistOpen}
                        onClick={() => setChecklistOpen((open) => !open)}
                      >
                        Checklist
                      </button>
                      <button type="button" className={`${topBtn} btn-primary`} onClick={() => startScan(true)} disabled={phase === "scanning"}>
                        Rescan
                      </button>
                      <button type="button" className={`${topBtn} btn-secondary`} onClick={() => downloadCsv(`psx-swing-${asOf}.csv`, rowsToCsv(shown))} disabled={shown.length === 0}>
                        CSV
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
          </div>
          {cachedNote && !cachedNote.includes("daily bars PSX feed") ? (
              <div className="load-note" role="status">
                <span className="load-note-mark" aria-hidden="true" />
                <span>{cachedNote}</span>
              </div>
          ) : null}
          {note ? <p className="mt-2 text-xs text-fg">{note}</p> : null}
          {error ? <p className="mt-2 text-sm text-down">{error}</p> : null}
        </header>
        ) : null}
        {tab === "scan" && selectedRow ? (
          <ScanReport
            row={selectedRow}
            chart={selectedChart}
            live={liveBoard?.items.find((item) => item.symbol === selectedRow.symbol) ?? null}
            onClose={() => setSelected(null)}
            onRsi={() => showRsi(selectedRow.symbol)}
            onZone={() => showZone(selectedRow.symbol)}
            onElder={() => showElder(selectedRow.symbol)}
            onAbcd={() => showAbcd(selectedRow.symbol)}
            onDesk={() => showDesk(selectedRow.symbol)}
            onPrice={() => showPrice(selectedRow.symbol)}
          />
        ) : tab === "scan" ? (
          <div className="scan-layout">
            {checklistOpen ? <ChecklistLogic /> : null}
            {rows.length > 0 ? (
              <p className="shrink-0 px-3 py-1.5">
                <button
                  type="button"
                  className={`scan-sum ${filters.actionableOnly ? "is-on" : ""}`}
                  aria-pressed={filters.actionableOnly}
                  onClick={() => setFilters((current) => ({ ...current, actionableOnly: !current.actionableOnly }))}
                >
                  {session === confirmedSessionDate() ? "Today's scan" : `Saved scan ${formatSession(session)}`}: {actionableCount} of {rows.length} rows are actionable.
                </button>
              </p>
            ) : null}
            <div className="scanner-table-wrap min-h-0 flex-1 overflow-auto">
              {shown.length === 0 ? (
                <div className="px-4 py-10 text-sm text-muted">
                  {phase === "scanning"
                    ? "Reading daily history for every KSE All Share name. The first pass takes longer; rows appear as each batch lands."
                    : exactSkip
                      ? `${exact}: ${exactSkip}`
                      : phase === "error"
                        ? "The scan did not finish. Use Rescan to try again."
                        : rows.length === 0
                          ? "No saved scan yet. It runs once after the close and stays until the next day's 17:00."
                          : "No setups match these filters."}
                </div>
              ) : (
                <table className="scan-table w-max min-w-full border-collapse text-left text-xs">
                  <caption className="sr-only">Swing setups sorted by score. {DISCLAIMER}</caption>
                  <thead className="sticky top-0 z-20 bg-surface text-muted">
                    <tr>
                      {COLUMNS.map((column) => {
                        const key = column.key;
                        const textCol = key === "symbol" || key === "bias" || key === "grade" || key === "impulse" || key === "weekly" || key === "demand" || key === "base" || key === "liq";
                        const tight = key === "entry" || key === "stop" || key === "tp1" || key === "tp2" || key === "tp3";
                        return (
                          <th key={column.label || "save"} className={`th-lab whitespace-nowrap border-b border-line px-1.5 py-1 font-medium ${textCol ? "is-text" : "is-num"} ${tight ? "is-tight" : ""}`}>
                            {key ? (
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 hover:text-fg"
                                title={column.title}
                                onClick={() =>
                                  setSort((current) =>
                                    current.key === key ? { key, dir: current.dir === "desc" ? "asc" : "desc" } : { key, dir: "desc" },
                                  )
                                }
                              >
                                {column.label}
                                {sort.key === key ? (
                                  <span className="font-mono text-xs text-accent">{sort.dir === "desc" ? "↓" : "↑"}</span>
                                ) : null}
                              </button>
                            ) : null}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((row) => {
                      const active = selected === row.symbol;
                      const cell = `whitespace-nowrap border-b border-line px-1.5 py-1 ${active ? "bg-surface-2" : "bg-bg group-hover:bg-surface-2"}`;
                      const logo = liveBoard?.items.find((item) => item.symbol === row.symbol)?.logo || logos.get(row.symbol) || "";
                      return (
                        <tr
                          key={row.symbol}
                          className={`group cursor-pointer ${isActionable(row) ? "is-actionable" : ""} ${scanPeek === row.symbol ? "is-open" : ""}`}
                          tabIndex={0}
                          aria-selected={active}
                          onClick={() => {
                            if (window.matchMedia("(max-width: 640px)").matches) {
                              setScanPeek((current) => {
                                const next = current === row.symbol ? null : row.symbol;
                                if (next) setActiveSymbol(next);
                                return next;
                              });
                              return;
                            }
                            setSelected((current) => {
                              const next = current === row.symbol ? null : row.symbol;
                              if (next) setActiveSymbol(next);
                              return next;
                            });
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter" && event.key !== " ") return;
                            event.preventDefault();
                            if (window.matchMedia("(max-width: 640px)").matches) {
                              setScanPeek((current) => (current === row.symbol ? null : row.symbol));
                              return;
                            }
                            setSelected((current) => {
                              const next = current === row.symbol ? null : row.symbol;
                              if (next) setActiveSymbol(next);
                              return next;
                            });
                          }}
                        >
                          <td data-label="Symbol" className={`${cell} sticky left-0 z-10 w-36 max-w-36`}>
                            <div className="flex min-w-0 items-center gap-1.5">
                              {logo ? (
                                <img
                                  src={logo}
                                  alt=""
                                  className="size-6 shrink-0 rounded-full bg-surface-2 object-cover"
                                  onError={(event) => {
                                    event.currentTarget.style.display = "none";
                                  }}
                                />
                              ) : (
                                <span className="logo-fallback" aria-hidden="true">{row.symbol.slice(0, 1)}</span>
                              )}
                              <div className="min-w-0">
                                <p className="truncate font-semibold leading-4">{row.symbol}</p>
                                {row.name !== row.symbol ? <p className="scan-co max-w-24 truncate text-xs leading-4 text-muted" title={row.name}>{row.name}</p> : null}
                              </div>
                            </div>
                          </td>
                          <td data-label="Close" className={`${cell} text-right font-mono`}>{formatPx(row.close)}</td>
                          <td data-label="Setup" className={cell}>
                            <button
                              type="button"
                              className="scan-setup btn-secondary"
                              onClick={(event) => {
                                event.stopPropagation();
                                setActiveSymbol(row.symbol);
                                setSelected(row.symbol);
                              }}
                            >
                              Setup
                            </button>
                          </td>
                          <td data-label="Bias" className={`${cell} ${row.bias === "LONG" ? "text-up" : row.bias === "SHORT" ? "text-down" : "text-muted"}`}>
                            <span className={`bias-mark ${row.bias === "LONG" ? "is-long" : row.bias === "SHORT" ? "is-short" : "is-flat"}`}>{row.bias === "NONE" ? "FLAT" : row.bias}</span>
                          </td>
                          <td data-label="Score" className={`${cell} text-right font-mono`}>{shownScore(row, scoreModel)}</td>
                          <td data-label="Checklist" className={cell} title="Sharton ki ginti hai, jeet ki probability nahi.">
                            <span className={shownGrade(row, scoreModel) === "A" ? "text-accent" : shownGrade(row, scoreModel) === "B" ? "text-up" : shownGrade(row, scoreModel) === "D" ? "text-muted" : "text-fg"}>
                              {shownGrade(row, scoreModel)}
                            </span>
                            {isActionable(row) ? (
                              <span className="ui-badge ui-badge-accent ml-1" title="No blockers, and the plan clears the frozen checklist.">Actionable</span>
                            ) : (
                              <button
                                type="button"
                                className="info-dot"
                                title={showRiskLimit(notActionableReasons(row).join(" · ")) || "Not actionable"}
                                aria-label="Not actionable"
                                onClick={(event) => event.stopPropagation()}
                              >
                                i
                              </button>
                            )}
                          </td>
                          <td data-label="Impulse" className={cell}>
                            <span className="inline-flex items-center gap-1">
                              <span
                                className={`size-2 rounded-full ${row.impulse === "green" ? "bg-up" : row.impulse === "red" ? "bg-down" : "bg-impulse"}`}
                                aria-hidden="true"
                              />
                              {row.impulse}
                            </span>
                          </td>
                          <td data-label="Weekly" className={`${cell} ${row.weeklyTrend === "up" ? "text-up" : row.weeklyTrend === "down" ? "text-down" : "text-muted"}`}>
                            {row.weeklyTrend}
                          </td>
                          <td data-label="RSI" className={`${cell} text-right font-mono ${row.rsi != null && row.rsi >= 70 ? "text-down" : row.rsi != null && row.rsi <= 30 ? "text-up" : ""}`}>
                            {row.rsi == null ? "—" : formatR(row.rsi)}
                          </td>
                          <td data-label="ADX" className={`${cell} text-right font-mono ${row.adx != null && row.adx >= 25 ? "text-accent" : ""}`}>
                            {row.adx == null ? "—" : formatR(row.adx)}
                          </td>
                          <td data-label="Entry" className={`${cell} text-right font-mono`}>
                            {formatPx(row.entry)}
                            {row.triggered ? <span className="ml-1 text-accent">through</span> : null}
                            {row.entryStatus === "late" ? <span className="ui-badge ui-badge-warn ml-1">late</span> : row.entryStatus === "far" ? <span className="ui-badge ui-badge-warn ml-1">far</span> : null}
                            {row.thinTrading ? <span className="ui-badge ui-badge-warn ml-1">thin</span> : null}
                            {row.lockRisk ? <span className="ui-badge ui-badge-warn ml-1">lock</span> : null}
                          </td>
                          <td data-label="SL" className={`${cell} text-right font-mono`}>{formatPx(row.stop)}</td>
                          <td data-label="TP1" className={`${cell} text-right font-mono`}>{formatPx(row.tp1)}</td>
                          <td data-label="TP2" className={`${cell} text-right font-mono`}>{formatPx(row.tp2)}</td>
                          <td data-label="TP3" className={`${cell} text-right font-mono`}>{formatPx(row.tp3)}</td>
                          <td data-label="Next" className={`${cell} text-right font-mono`}>
                            {formatPx(row.nextLevel)}
                            {row.nextLevelLabel ? <span className="ml-1 text-muted">{row.nextLevelLabel}</span> : null}
                          </td>
                          <td data-label="R" className={`${cell} text-right font-mono ${row.rToLevel != null && row.rToLevel < 1 ? "text-down" : ""}`}>
                            {formatR(row.rToLevel)}
                          </td>
                          <td data-label="Shares" className={`${cell} text-right font-mono`}>{formatInt(row.shares)}</td>
                          <td data-label="Demand" className={cell}>{row.nearDemand ? "Yes" : "No"}</td>
                          <td data-label="Base" className={cell}>{row.bias === "SHORT" ? (row.baseBreakdown ? "Breakdown" : "No") : row.baseBreakout ? "Yes" : "No"}</td>
                          <td data-label="Buy" className={`${cell} text-right font-mono`}>{formatPx(row.buySide)}</td>
                          <td data-label="Sell" className={`${cell} text-right font-mono`}>{formatPx(row.sellSide)}</td>
                          <td data-label="Liq" className={cell}>{row.liquiditySide === "above" ? "Above" : row.liquiditySide === "below" ? "Below" : "—"}</td>
                          <td data-label="Dist" className={`${cell} text-right font-mono ${row.liquidityDist != null && row.liquidityDist <= 1.5 ? "text-accent" : ""}`}>
                            {formatR(row.liquidityDist)}
                          </td>
                          <td data-label="Vol" className={`${cell} text-right font-mono ${row.volMultiple != null && row.volMultiple >= 1.5 ? "text-accent" : ""}`}>
                            {row.volMultiple == null ? "—" : `${formatR(row.volMultiple)}×`}
                          </td>
                          <td data-label="Off 52w" className={`${cell} text-right font-mono ${row.distHigh52 != null && row.distHigh52 <= 3 ? "text-accent" : ""}`}>
                            {row.distHigh52 == null ? "—" : `${formatR(row.distHigh52)}%`}
                          </td>
                          <td data-label="52w H" className={`${cell} text-right font-mono`}>{formatPx(row.high52)}</td>
                          <td data-label="52w L" className={`${cell} text-right font-mono`}>{formatPx(row.low52)}</td>
                          <td data-label="Bear" className={`${cell} text-right font-mono`}>
                            {formatPx(row.bearPower)}
                            <span className={`ml-1 ${row.bias === "LONG" && row.bearScore > 0 ? "text-accent" : "text-muted"}`}>
                              {row.bearScore}/15
                            </span>
                          </td>
                          <td data-label="Bull" className={`${cell} text-right font-mono`}>
                            {formatPx(row.bullPower)}
                            <span className={`ml-1 ${row.bias === "SHORT" && row.bullScore > 0 ? "text-accent" : "text-muted"}`}>
                              {row.bullScore}/15
                            </span>
                          </td>
                          <td data-label="RS" className={`${cell} text-right font-mono ${row.rs20 != null && row.rs20 > 0 ? "text-up" : row.rs20 != null && row.rs20 < 0 ? "text-down" : ""}`}>
                            {row.rs20 == null ? "—" : `${row.rs20 > 0 ? "+" : ""}${formatR(row.rs20)}%`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
              <MissList note={cachedNote} misses={misses} scanning={phase === "scanning"} onRescan={() => startScan(true)} />
            </div>
            <ForwardTestPanel book={forwardBook} notices={circuitNotes} onOpenAlerts={() => setTab("alerts")} />
          </div>
        ) : tab === "live" && liveView === "desk" ? (
          <SwingDeskPanel
            live={liveBoard?.items ?? []}
            kse={tape.items.find((item) => item.label === "KSE-100") ?? null}
            cached={seriesRef.current}
            ensureBars={ensureBars}
            focus={deskFocus}
            homeKey={deskHome}
            onSymbol={(symbol) => {
              setDeskSymbol(symbol);
              if (symbol) setActiveSymbol(symbol);
            }}
            onRsi={showRsi}
            onZone={showZone}
            onElder={showElder}
            onAbcd={showAbcd}
            onPrice={showPrice}
            onCloseFocus={() => {
              setDeskFocus(null);
              setLiveView("board");
            }}
          />
        ) : tab === "live" && liveView === "intraday" && intradaySymbol ? (
          <IntradayDesk
            symbol={intradaySymbol}
            quote={liveBoard?.items.find((item) => item.symbol === intradaySymbol) ?? null}
            barsFor={barsFor}
            ensureBars={ensureBars}
            benchmark={benchmarkRef.current.at(-1)?.time ? `KSE-100 ${benchmarkRef.current.at(-1)?.time}` : ""}
            onClose={() => setIntradaySymbol(null)}
            onRsi={() => showRsi(intradaySymbol)}
            onZone={() => showZone(intradaySymbol)}
            onElder={() => showElder(intradaySymbol)}
            onAbcd={() => showAbcd(intradaySymbol)}
            onDesk={() => showDesk(intradaySymbol)}
            onPrice={() => showPrice(intradaySymbol)}
            start={intradayStart}
          />
        ) : tab === "live" && liveView === "intraday" ? (
          <IntradayPanel
            rows={rows}
            items={seriesRef.current}
            live={liveBoard?.items ?? []}
            scanning={phase === "scanning"}
            onOpen={(symbol) => {
              setActiveSymbol(symbol);
              setIntradayStart("setup");
              setIntradaySymbol(symbol);
            }}
          />
        ) : tab === "live" && liveView === "gainer" ? (
          <MoverBoard board={liveBoard} busy={liveBusy} error={liveError} side="gainer" query={filters.query} sector={filters.sector} closes={rows} />
        ) : tab === "live" && liveView === "loser" ? (
          <MoverBoard board={liveBoard} busy={liveBusy} error={liveError} side="loser" query={filters.query} sector={filters.sector} closes={rows} />
        ) : tab === "live" && liveView === "points" ? (
          <PointBoard />
        ) : tab === "live" && liveView === "heat" ? (
          <HeatmapBoard />
        ) : tab === "live" && liveView === "wrap" ? (
          <MarketWrap live={liveBoard?.items ?? []} tape={tape.items} busy={liveBusy} />
        ) : tab === "live" && liveView === "week" ? (
          <WeeklyWrap benchmark={benchmarkRef.current} cached={seriesRef.current} />
        ) : tab === "live" && liveView === "fipi" ? (
          <FipiPanel />
        ) : tab === "live" ? (
          <LiveBoard
            board={liveBoard}
            busy={liveBusy}
            error={liveError}
            query={filters.query}
            sector={filters.sector}
            closes={rows}
            benchmark={benchmarkRef.current.at(-1)?.time ? `KSE-100 ${benchmarkRef.current.at(-1)?.time}` : ""}
            barsFor={barsFor}
            ensureBars={ensureBars}
            kmi={kmiRef.current}
            scoreModel={scoreModel}
            misses={misses}
            missNote={cachedNote}
            scanning={phase === "scanning"}
            onRescan={() => startScan(true)}
            picked={liveSymbol}
            onPick={(symbol) => {
              setLiveSymbol(symbol);
              if (symbol) setActiveSymbol(symbol);
            }}
            onJump={(symbol, dest) => {
              if (dest === "rsi") {
                showRsi(symbol);
                return;
              }
              if (dest === "zone") {
                showZone(symbol);
                return;
              }
              if (dest === "elder") {
                showElder(symbol);
                return;
              }
              if (dest === "abcd") {
                showAbcd(symbol);
                return;
              }
              if (dest === "price") {
                showPrice(symbol);
                return;
              }
              if (dest === "desk") {
                showDesk(symbol);
                return;
              }
              if (dest === "m15") {
                const next = symbol.trim().toUpperCase();
                if (!next) return;
                setActiveSymbol(next);
                setIntradayStart("m15");
                setIntradaySymbol(next);
                setLiveView("intraday");
                setLiveSymbol(null);
                setTab("live");
                return;
              }
              showScan(symbol);
            }}
          />
        ) : tab === "fundamentals" ? (
          <FundamentalsPanel initialSymbol={/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(filters.query.trim().toUpperCase()) ? filters.query.trim().toUpperCase() : ""} />
        ) : tab === "portfolio" ? (
          <PortfolioPanel live={liveBoard?.items ?? []} liveAt={liveBoard?.at ?? null} sessionOpen={liveBoard?.sessionOpen ?? false} closes={rows} onOpen={(symbol) => setSelected(symbol)} />
        ) : tab === "report" ? (
          <DailyReportPanel />
        ) : tab === "price" ? (
          <HistoryPanel
            key={`${priceHome}-${priceSymbol}`}
            initialSymbol={priceSymbol}
            quotes={liveBoard?.items ?? []}
            onSymbol={setActiveSymbol}
            onHome={() => {
              setPriceSymbol("");
              setPriceHome((value) => value + 1);
            }}
          />
        ) : tab === "rsi" ? (
          <RsiChartPanel
            key={`${rsiHome}-${rsiSymbol}`}
            initialSymbol={rsiSymbol}
            quotes={liveBoard?.items ?? []}
            onSymbol={setActiveSymbol}
            onHome={() => {
              setRsiSymbol("");
              setRsiHome((value) => value + 1);
            }}
          />
        ) : tab === "setup" ? (
          <SetupPanel
            key={`${setupHome}-${setupSymbol}`}
            initialSymbol={setupSymbol}
            quotes={liveBoard?.items ?? []}
            onSymbol={setActiveSymbol}
            onHome={() => {
              setSetupSymbol("");
              setSetupHome((value) => value + 1);
            }}
          />
        ) : tab === "abcd" ? (
          <AbcdPanel
            key={`${abcdHome}-${abcdSymbol}`}
            initialSymbol={abcdSymbol}
            quotes={liveBoard?.items ?? []}
            onSymbol={setActiveSymbol}
            onHome={() => {
              setAbcdSymbol("");
              setAbcdHome((value) => value + 1);
            }}
          />
        ) : tab === "alerts" ? (
          <AlertsPanel />
        ) : tab === "elder" ? (
          <ElderPanel
            key={`${elderHome}-${elderSymbol}`}
            asOf={asOf}
            initialSymbol={elderSymbol}
            quotes={liveBoard?.items ?? []}
            onSymbol={setActiveSymbol}
            onHome={() => {
              setElderSymbol("");
              setElderHome((value) => value + 1);
              setFilters((current) => ({ ...current, query: "" }));
            }}
          />
        ) : tab === "top" && selectedRow ? (
          <ScanReport row={selectedRow} chart={selectedChart} live={liveBoard?.items.find((item) => item.symbol === selectedRow.symbol) ?? null} onClose={() => setSelected(null)} onRsi={() => showRsi(selectedRow.symbol)} onZone={() => showZone(selectedRow.symbol)} onElder={() => showElder(selectedRow.symbol)} onAbcd={() => showAbcd(selectedRow.symbol)} onDesk={() => showDesk(selectedRow.symbol)} onPrice={() => showPrice(selectedRow.symbol)} />
        ) : tab === "top" ? (
          <TopTenPanel
            rows={rows}
            items={seriesRef.current}
            live={liveBoard?.items ?? []}
            scanning={phase === "scanning"}
            onOpen={(symbol) => {
              setActiveSymbol(symbol);
              setSelected(symbol);
            }}
          />
        ) : null}
      </div>
                {filtersOpen ? (
              <div className="fixed inset-0 z-40 flex justify-end bg-bg/70" onClick={() => setFiltersOpen(false)}>
                <div
                  className="flex h-full w-full max-w-sm flex-col gap-3 overflow-auto border-l border-line bg-surface p-4"
                  onClick={(event) => event.stopPropagation()}
                >
                  <div className="flex items-center justify-between gap-3">
                    <h2 className="text-base font-semibold">Filters</h2>
                    <button type="button" className={btn} onClick={() => setFiltersOpen(false)}>
                      <X className="size-4" aria-hidden="true" />
                      Close
                    </button>
                  </div>
              <div className="filter-fields grid gap-2">
                <label className="block text-xs text-muted lg:col-span-2">
                  Search
                  <input
                    className={`${field} mt-1`}
                    value={filters.query}
                    placeholder="Symbol or name"
                    onChange={(event) => setFilters({ ...filters, query: event.target.value })}
                  />
                </label>
                <label className="block text-xs text-muted">
                  Bias
                  <select
                    className={`${field} mt-1`}
                    value={filters.bias}
                    onChange={(event) => setFilters({ ...filters, bias: event.target.value as BiasFilter })}
                  >
                    <option value="ALL">All</option>
                    <option value="LONG">Long</option>
                    <option value="SHORT" disabled={settings.longOnly}>
                      Short
                    </option>
                  </select>
                </label>
                <label className="block text-xs text-muted">
                  Min score ({scoreModel.toUpperCase()})
                  <input
                    className={`${field} mt-1`}
                    type="number"
                    min={0}
                    max={100}
                    value={filters.minScore}
                    onChange={(event) => setFilters({ ...filters, minScore: Number(event.target.value) || 0 })}
                  />
                </label>
                <label className="block text-xs text-muted" title="Sharton ki ginti hai, jeet ki probability nahi.">
                  Checklist score
                  <select
                    className={`${field} mt-1`}
                    value={filters.grade}
                    onChange={(event) => setFilters({ ...filters, grade: event.target.value as GradeFilter })}
                  >
                    <option value="ALL">Any</option>
                    <option value="A">A</option>
                    <option value="B">B and up</option>
                    <option value="C">C and up</option>
                  </select>
                </label>
                <div className="flex flex-wrap items-end gap-2 sm:col-span-2 lg:col-span-6">
                  <button type="button" className={scoreModel === "v1" ? btnAccent : btn} aria-pressed={scoreModel === "v1"} onClick={() => setScoreModel("v1")}>
                    Score V1
                  </button>
                  <button type="button" className={scoreModel === "v2" ? btnAccent : btn} aria-pressed={scoreModel === "v2"} onClick={() => setScoreModel("v2")}>
                    Score V2
                  </button>
                  <button type="button" className={settings.longOnly ? btnAccent : btn} aria-pressed={settings.longOnly} onClick={toggleLongOnly}>
                    Long only
                  </button>
                  <button
                    type="button"
                    className={filters.actionableOnly ? btnAccent : btn}
                    aria-pressed={filters.actionableOnly}
                    title={showRiskLimit("No blockers, stop inside one circuit, TP2 at least 2R, entry not far or late.")}
                    onClick={() => setFilters({ ...filters, actionableOnly: !filters.actionableOnly })}
                  >
                    Actionable
                  </button>
                  <button
                    type="button"
                    className={filters.nearDemand ? btnAccent : btn}
                    aria-pressed={filters.nearDemand}
                    onClick={() => setFilters({ ...filters, nearDemand: !filters.nearDemand })}
                  >
                    Near demand
                  </button>
                  <button
                    type="button"
                    className={filters.baseBreakout ? btnAccent : btn}
                    aria-pressed={filters.baseBreakout}
                    onClick={() => setFilters({ ...filters, baseBreakout: !filters.baseBreakout })}
                  >
                    Base breakout
                  </button>
                  <button
                    type="button"
                    className={filters.nearLiquidity ? btnAccent : btn}
                    aria-pressed={filters.nearLiquidity}
                    onClick={() => setFilters({ ...filters, nearLiquidity: !filters.nearLiquidity })}
                  >
                    Near liquidity
                  </button>
                  <button
                    type="button"
                    className={filters.volumeExpansion ? btnAccent : btn}
                    aria-pressed={filters.volumeExpansion}
                    onClick={() => setFilters({ ...filters, volumeExpansion: !filters.volumeExpansion })}
                  >
                    Volume expansion
                  </button>
                  <button
                    type="button"
                    className={filters.nearHigh52 ? btnAccent : btn}
                    aria-pressed={filters.nearHigh52}
                    onClick={() => setFilters({ ...filters, nearHigh52: !filters.nearHigh52 })}
                  >
                    Near 52w high
                  </button>
                  <button
                    type="button"
                    className={filters.trending ? btnAccent : btn}
                    aria-pressed={filters.trending}
                    onClick={() => setFilters({ ...filters, trending: !filters.trending })}
                  >
                    ADX trending
                  </button>
                  <button
                    type="button"
                    className={filters.beatingIndex ? btnAccent : btn}
                    aria-pressed={filters.beatingIndex}
                    onClick={() => setFilters({ ...filters, beatingIndex: !filters.beatingIndex })}
                  >
                    Beating KSE-100
                  </button>
                </div>
              </div>
                </div>
              </div>
            ) : null}

      </div>
      {settingsOpen ? (
        <SettingsDialog value={settings} busy={phase === "scanning"} onClose={() => setSettingsOpen(false)} onApply={applySettings} />
      ) : null}
      </div>
      <footer className="app-foot is-status">
        <p>{DISCLAIMER}</p>
      </footer>
    </div>
  );
}

function fmtStat(n: number | null, digits = 2): string {
  return n == null || Number.isNaN(n) ? "—" : n.toFixed(digits);
}

function forwardLine(label: string, summary: ForwardSummary): string {
  const dates = summary.firstDate && summary.lastDate ? `${formatSession(summary.firstDate)} to ${formatSession(summary.lastDate)} (${summary.dates} dates)` : "no dates";
  const fill = summary.fillRate == null ? "fill rate not yet" : `fill rate ${(summary.fillRate * 100).toFixed(1)}% (${summary.fills}/${summary.decided})`;
  const mean = summary.meanR == null ? "mean R waits for a closed trade" : `mean R ${fmtStat(summary.meanR)}`;
  const win = summary.winRate == null ? "win rate —" : `win rate ${(summary.winRate * 100).toFixed(1)}% of ${summary.closed} closed`;
  const ci = summary.ci95[0] == null ? "95% CI —" : `95% CI ${fmtStat(summary.ci95[0])} to ${fmtStat(summary.ci95[1])}`;
  return `${label}: ${summary.signals} signals, ${dates}, ${fill}, ${mean}, ${win}, ${ci}.`;
}

function ForwardTestPanel({ book, notices, onOpenAlerts }: { book: ForwardBook | null; notices: PsxAlert[]; onOpenAlerts: () => void }) {
  const published = useMemo(() => book?.records.filter((row) => row.signal.plan == null || row.signal.plan === "published") ?? [], [book]);
  const capped = useMemo(() => book?.records.filter((row) => row.signal.plan === "capped") ?? [], [book]);
  const elder = useMemo(() => book?.records.filter((row) => row.signal.plan === "elder") ?? [], [book]);
  const all = useMemo(() => summarize(published), [published]);
  const actionable = useMemo(() => summarize(published.filter((row) => row.signal.actionable)), [published]);
  const cappedSummary = useMemo(() => summarize(capped), [capped]);
  const elderSummary = useMemo(() => summarize(elder), [elder]);
  const canExport = Boolean(book && (book.records.length > 0 || book.missed.length > 0));
  const [open, setOpen] = useState(false);
  useEffect(() => {
    try {
      setOpen(window.localStorage.getItem("psx-forward-details") === "1");
    } catch {
      setOpen(false);
    }
  }, []);
  const toggle = () => {
    setOpen((current) => {
      const next = !current;
      try {
        window.localStorage.setItem("psx-forward-details", next ? "1" : "0");
      } catch {
        /* the panel still opens for this visit */
      }
      return next;
    });
  };
  const fill = all.fillRate == null ? "—" : `${(all.fillRate * 100).toFixed(1)}%`;
  const mean = all.meanR == null ? "—" : fmtStat(all.meanR);
  const win = all.winRate == null ? "—" : `${(all.winRate * 100).toFixed(1)}%`;
  return (
    <section className="fwd-panel shrink-0 border-b border-line px-3 py-2 text-xs text-muted">
      <div className="fwd-bar">
        <p className="font-semibold text-fg">Forward test</p>
        <p className="fwd-count font-mono">Signals {all.signals} · Fill {fill} · Mean R {mean} · Win {win}</p>
        <button type="button" className="btn-secondary h-8 rounded-md px-2 text-xs font-medium" aria-expanded={open} onClick={toggle}>
          {open ? "Hide details" : "Show details"}
        </button>
        <button
          type="button"
          className="btn-secondary inline-flex h-8 items-center rounded-md px-2 text-xs font-medium disabled:opacity-50"
          disabled={!canExport}
          onClick={() => book && downloadCsv("psx-forward-test.csv", forwardCsv(book.records, book.missed))}
        >
          Export CSV
        </button>
        <div className="forward-alert"><AlertNotice notices={notices} onOpen={onOpenAlerts} /></div>
      </div>
      {open ? (
        <>
          {book && all.signals > 0 ? (
            <div className="fwd-cards">
              <article className="fwd-card"><p>Signals</p><strong>{all.signals}</strong></article>
              <article className="fwd-card"><p>Fill rate</p><strong>{all.fillRate == null ? "—" : `${(all.fillRate * 100).toFixed(1)}%`}</strong></article>
              <article className="fwd-card"><p>Mean R</p><strong>{all.meanR == null ? "—" : fmtStat(all.meanR)}</strong></article>
              <article className="fwd-card"><p>Win rate</p><strong>{all.winRate == null ? "—" : `${(all.winRate * 100).toFixed(1)}%`}</strong></article>
            </div>
          ) : null}
          <div className="fwd-note">
            <p>Logged only while that session's 17:00 window is still open. A day the app never opened in that window is marked missed and is not filled in later. Published keeps the scanner stop. Capped stop is the nearer of that stop and 3 ATR, and is skipped when the risk is wider than 7.5%. Neither plan is rewritten.</p>
            <div className="fwd-lines">
            {book && (all.signals > 0 || cappedSummary.signals > 0 || elderSummary.signals > 0 || book.missed.length > 0) ? (
              <>
                {all.signals > 0 ? <p>{forwardLine("Published", all)}</p> : null}
                {all.signals > 0 ? <p>{forwardLine("Published, actionable", actionable)}</p> : null}
                {cappedSummary.signals > 0 ? <p>{forwardLine("Capped stop", cappedSummary)}</p> : <p>Capped stop: none yet. A name is skipped when 3 ATR is still wider than 7.5%.</p>}
                {elderSummary.signals > 0 ? <p>{forwardLine("Elder", elderSummary)}</p> : null}
                {book.missed.length > 0 ? <p>Missed, not backfilled: {book.missed.map((day) => formatSession(day)).join(", ")}.</p> : null}
                <p>
                  Independent closed trades {all.independent} published, {cappedSummary.independent} capped. Weights stay frozen until a plan has at least 300 and that plan's week-cluster 98.3% CI is entirely above zero
                  {all.ci983[0] != null ? ` (published now ${fmtStat(all.ci983[0])} to ${fmtStat(all.ci983[1])})` : ""}. This log does not change the score.
                </p>
              </>
            ) : (
              <p>No confirmed long signals in the log yet. The next scan inside the 17:00 window starts it.</p>
            )}
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}

function QualityBadges({ row }: { row: ScanRow }) {
  const chips: { label: string; title?: string; className: string }[] = [];
  if (row.marketRegime) chips.push({ label: row.marketRegime, className: "ui-badge ui-badge-quiet" });
  if (row.entryStatus && row.entryStatus !== "actionable") chips.push({ label: row.entryStatus, className: "ui-badge ui-badge-warn" });
  if (row.thinTrading) chips.push({ label: "thin", className: "ui-badge ui-badge-warn" });
  if (row.lockRisk) chips.push({ label: "lock", className: "ui-badge ui-badge-warn" });
  if (row.weeklyProvisional && row.weeklyProvisional !== row.weeklyTrend) chips.push({ label: `open week ${row.weeklyProvisional}`, className: "ui-badge ui-badge-quiet" });
  if (row.corporateSuspect) chips.push({ label: "Corporate action suspected", title: row.blockers?.find((item) => item.startsWith("Corporate action")) ?? row.corporateSuspect, className: "ui-badge ui-badge-warn" });
  if (isActionable(row)) chips.push({ label: "Actionable", title: "No blockers, and the plan clears the frozen checklist.", className: "ui-badge ui-badge-accent" });
  else {
    const reasons = notActionableReasons(row);
    chips.push({ label: "Not actionable", title: reasons.length ? showRiskLimit(reasons.join(" · ")) : "Not actionable", className: "ui-badge ui-badge-quiet" });
  }
  if (chips.length === 0) return null;
  return (
    <p className="mt-1 flex flex-wrap gap-1">
      {chips.map((chip, index) => (
        <span key={`${chip.label}-${index}`} title={chip.title ?? chip.label} className={chip.className}>
          {chip.label}
        </span>
      ))}
    </p>
  );
}

function ChecklistLogic() {
  return (
    <div className="check-logic shrink-0">
      <section>
        <h3>Score V1</h3>
        <p>Ten checks, 100 points. The letter is the count of conditions, not a win probability. No weekly bias scores 0.</p>
        <ul>
          <li>Weekly MACD slope on that side, 20</li>
          <li>Weekly MACD on the same side of zero, 5</li>
          <li>Weekly close on the same side of EMA 13, 5</li>
          <li>Force Index pullback: long below 0, short above 0, 15</li>
          <li>Bear or bull power on that side and improving, 15. Only on that side, 5</li>
          <li>Impulse green or red, 10. Blue, 5</li>
          <li>Near demand or supply, 10</li>
          <li>Base breakout or breakdown, 10</li>
          <li>Close on the same side of EMA 200, 5</li>
          <li>ADX at least 20, 5</li>
        </ul>
        <p>After the points, a cap can hold the score down. Next level under 1.5R, ADX under 18, close on the wrong side of EMA 50, or a stop wider than the 7.5% risk limit: 59. Triggered with volume under 1.5×, or 20-day relative strength against the bias: 74. Long RSI 70 or higher, or short RSI 30 or lower: 69.</p>
      </section>
      <section>
        <h3>Score V2</h3>
        <p>A separate total, also capped at 100. It does not change V1. Same letters: A from 75, B from 60, C from 45, otherwise D.</p>
        <ul>
          <li>Context, 30. Weekly slope 15, weekly MACD 5, weekly EMA 13 is 5, EMA 200 is 5</li>
          <li>Market regime, 10. Strong tape for a long, or weak tape for a short, is 10. Neutral is 4</li>
          <li>Volume, 10. At least 1× is 5. Up/down volume and OBV on the same side add 5</li>
          <li>ADX at least 20 with DI on the same side, 5</li>
          <li>Setup, 30. A pullback is force 10, power 10, and a fresh zone 10. A breakout is the base 15 and volume of at least 1.5× for 15</li>
          <li>Relative strength, up to 15, added after the whole list is scored: universe rank 8, sector rank 7</li>
        </ul>
      </section>
    </div>
  );
}

function ScanReport({ row, chart, live, onClose, onRsi, onZone, onElder, onAbcd, onDesk, onPrice }: { row: ScanRow; chart: ChartModel | null; live?: { price: number; change: number; changePct: number } | null; onClose: () => void; onRsi: () => void; onZone: () => void; onElder: () => void; onAbcd: () => void; onDesk: () => void; onPrice: () => void }) {
  const tone = row.bias === "LONG" ? "text-up" : row.bias === "SHORT" ? "text-down" : "text-muted";
  const maxScore = Math.max(...row.parts.map((part) => part.max), 1);
  return (
    <div className="scan-detail min-h-0 flex-1 overflow-auto bg-bg">
      <div className="grid gap-3 p-3 sm:p-4">
        <section className="detail-card rounded-xl border border-line bg-white p-4">
          <div className="flex flex-col gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold tracking-[0.14em] text-accent">{row.sector || "SCANNER"}</p>
              <h2 className="symbol-xl mt-1 text-fg">{row.symbol}</h2>
              {row.name !== row.symbol ? <p className="text-sm text-muted">{row.name}</p> : null}
              <p className="mt-1 font-mono text-sm text-fg">
                {formatPx(row.close)}
                {live && live.price > 0 ? <span className="ml-3 font-semibold text-warn">Live {formatPx(live.price)}</span> : null}
              </p>
              <p className={`mt-1 text-sm font-semibold ${tone}`}>
                {row.bias === "NONE" ? "Flat" : row.bias} · {row.score}/100
                <span className="grade-pill ml-2" title="Sharton ki ginti hai, jeet ki probability nahi.">Checklist score {row.grade}</span>
                {row.scoreV2 != null ? <span className="ml-2 text-xs font-medium text-muted">V2 {row.scoreV2}/{row.gradeV2}</span> : null}
              </p>
              <QualityBadges row={row} />
              <p className="mt-1 max-w-xl text-xs leading-5 text-muted">{showRiskLimit("Daily swing. The weekly trend sets the side. A name on the wrong side of EMA 50, with ADX under 18, a late RSI, or a stop wider than one circuit, cannot grade A.")}</p>
            </div>
            <div className="detail-actions">
              <div className="seg">
                <button type="button" className="btn-secondary" onMouseDown={(event) => event.stopPropagation()} onClick={onRsi}>RSI chart</button>
                <button type="button" className="btn-secondary" onMouseDown={(event) => event.stopPropagation()} onClick={onPrice}>Price</button>
                <button type="button" className="btn-secondary" onMouseDown={(event) => event.stopPropagation()} onClick={onZone}>Demand zone</button>
                <button type="button" className="btn-secondary" onMouseDown={(event) => event.stopPropagation()} onClick={onElder}>Elder</button>
                <button type="button" className="btn-secondary" onMouseDown={(event) => event.stopPropagation()} onClick={onAbcd}>ABCD</button>
                <button type="button" className="btn-secondary" onMouseDown={(event) => event.stopPropagation()} onClick={onDesk}>Swing desk</button>
              </div>
              <div className="detail-actions-end">
                <button type="button" className="btn-secondary h-9 rounded-md px-3 text-sm" onClick={() => downloadScanJpeg(row, chart)}>JPEG</button>
                <button type="button" className="icon-x" aria-label="Close" onClick={onClose}>
                  <X className="size-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
          <dl className="plan-row mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:hidden">
            <PlanChip label="Entry" value={row.entry == null ? "Not given" : formatPx(row.entry)} tone="teal" />
            <PlanChip label="Stop" value={row.stop == null ? "Not given" : formatPx(row.stop)} tone="red" />
            <PlanChip label="TP1" value={row.tp1 == null ? "Not given" : formatPx(row.tp1)} tone="green" />
            <PlanChip label="TP2" value={row.tp2 == null ? "Not given" : formatPx(row.tp2)} tone="green" />
            <PlanChip label="TP3" value={row.tp3 == null ? "Not given" : formatPx(row.tp3)} tone="green" />
            <PlanChip label="R" value={row.rToLevel == null ? "—" : `${formatR(row.rToLevel)}R`} tone="gold" />
          </dl>
          {row.stop != null ? (
            <p className="mt-3 text-sm text-muted">
              {row.bias === "SHORT" ? `Invalid if the daily close is above ${formatPx(row.stop)}.` : `Invalid if the daily close is below ${formatPx(row.stop)}.`}
            </p>
          ) : null}
        </section>
        <div className="detail-split grid items-stretch gap-3">
          <section className="detail-card overflow-hidden rounded-xl border border-line bg-white p-3">
            <h3 className="mb-2 text-sm font-semibold">Price</h3>
            {chart ? <PriceChart model={chart} livePrice={live?.price} className="chart-tall w-full" /> : <p className="text-sm text-muted">The chart is saved with the next scan.</p>}
          </section>
          <section className="detail-card flex flex-col rounded-xl border border-line bg-white p-4">
            <h3 className="text-sm font-semibold">Score V1 {row.score}/100</h3>
            <dl className="plan-row mt-3 hidden grid-cols-2 gap-2 xl:grid">
              <PlanChip label="Entry" value={row.entry == null ? "Not given" : formatPx(row.entry)} tone="teal" />
              <PlanChip label="Stop" value={row.stop == null ? "Not given" : formatPx(row.stop)} tone="red" />
              <PlanChip label="TP1" value={row.tp1 == null ? "Not given" : formatPx(row.tp1)} tone="green" />
              <PlanChip label="TP2" value={row.tp2 == null ? "Not given" : formatPx(row.tp2)} tone="green" />
              <PlanChip label="TP3" value={row.tp3 == null ? "Not given" : formatPx(row.tp3)} tone="green" />
              <PlanChip label="R" value={row.rToLevel == null ? "—" : `${formatR(row.rToLevel)}R`} tone="gold" />
            </dl>
            <ul className="mt-3 grid gap-3">
              {row.parts.map((part) => (
                <li key={part.id}>
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className="text-muted">{part.label}</span>
                    <span className="font-mono text-xs">
                      {part.points}/{part.max}
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
                    <div className="h-full rounded-full bg-accent" style={{ width: `${(part.points / (part.max || maxScore)) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
            <h3 className="mt-4 text-sm font-semibold">Score V2 {row.scoreV2 == null ? "" : `${row.scoreV2}/100`}</h3>
            <ul className="mt-3 grid gap-3">
              {[
                { id: "context", label: "Context", points: row.v2Parts?.context ?? 0, max: 30 },
                { id: "regime", label: "Market regime", points: row.v2Parts?.regime ?? 0, max: 10 },
                { id: "volume", label: "Volume and accumulation", points: row.v2Parts?.volume ?? 0, max: 10 },
                { id: "adx", label: "ADX with DI", points: row.v2Parts?.adx ?? 0, max: 5 },
                { id: "setup", label: "Setup", points: row.v2Parts?.setup ?? 0, max: 30 },
                { id: "rs", label: "Relative strength", points: row.v2Parts?.rs ?? 0, max: 15 },
              ].map((part) => (
                <li key={part.id}>
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className="text-muted">{part.label}</span>
                    <span className="font-mono text-xs">
                      {part.points}/{part.max}
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
                    <div className="h-full rounded-full bg-accent" style={{ width: `${(part.points / part.max) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>
        <section className="rounded-2xl border border-line bg-white p-4 shadow-sm">
          <h3 className="text-sm font-semibold">Technical note</h3>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-fg">{technicalNote(row)}</p>
        </section>
        <p className="text-xs text-muted">{DISCLAIMER}</p>
      </div>
    </div>
  );
}

function PlanChip({ label, value, tone }: { label: string; value: string; tone: "teal" | "red" | "green" | "gold" }) {
  const skin =
    tone === "red"
      ? "border-[#f0c2c8] tint-down"
      : tone === "green"
        ? "border-[#b7ddd2] tint-up"
        : tone === "gold"
          ? "border-[#ead7a2] tint-warn"
          : "border-[#b7d4d8] bg-surface-2";
  return (
    <div className={`rounded-xl border px-3 py-2 ${skin}`}>
      <p className="text-xs font-semibold tracking-wide text-muted">{label}</p>
      <p className="font-mono text-sm">{value}</p>
    </div>
  );
}

function technicalNote(row: ScanRow) {
  const side = row.bias === "SHORT" ? "short" : row.bias === "LONG" ? "long" : "flat read";
  const weekly = row.weeklyTrend === "up" ? "The weekly trend is up" : row.weeklyTrend === "down" ? "The weekly trend is down" : "The weekly trend is flat";
  const impulse = row.impulse === "green" ? "The latest impulse candle is green." : row.impulse === "red" ? "The latest impulse candle is red." : "The latest impulse is mixed.";
  const rsi =
    row.rsi == null
      ? "RSI is not available."
      : row.rsi >= 70
        ? `RSI is ${formatR(row.rsi)}, stretched on the high side.`
        : row.rsi <= 30
          ? `RSI is ${formatR(row.rsi)}, washed out.`
          : `RSI is ${formatR(row.rsi)}, sitting in the middle of the range.`;
  const adx = row.adx == null ? "" : row.adx >= 25 ? ` ADX at ${formatR(row.adx)} says the trend has some strength.` : ` ADX at ${formatR(row.adx)} says the trend is still soft.`;
  const place = row.nearDemand ? "Price is near demand." : row.nearSupply ? "Price is near supply." : "Price is between the nearest demand and supply.";
  const base =
    row.bias === "SHORT"
      ? row.baseBreakdown
        ? "The base has broken down."
        : "There is no clean breakdown yet."
      : row.baseBreakout
        ? "The base has broken out."
        : "There is no clean breakout yet.";
  const vol =
    row.volMultiple == null
      ? ""
      : row.volMultiple >= 1.5
        ? ` Volume is ${formatR(row.volMultiple)} times the 20-day average, so the move has participation.`
        : ` Volume is ${formatR(row.volMultiple)} times average, so participation is ordinary.`;
  const high = row.distHigh52 == null ? "" : ` The close is ${formatR(row.distHigh52)}% under the 52-week high.`;
  const targets = [row.tp1, row.tp2, row.tp3].filter((level): level is number => level != null).map((level) => formatPx(level));
  const plan =
    row.entry != null && row.stop != null
      ? ` The ${row.setup} ${side} plan uses ${formatPx(row.entry)} as entry and ${formatPx(row.stop)} as the stop${targets.length ? `, with targets at ${targets.join(", ")}` : ""}.`
      : " A complete entry and stop could not be placed.";
  const room = row.rToLevel != null && row.rToLevel < 1.5 ? " The next real level is inside 1.5R, so the target stops there instead of a measured move." : "";
  const circuit = row.circuitRisk ? showRiskLimit(" The stop is wider than one ordinary PSX circuit, so a gap can pass it.") : "";
  const index =
    row.rs20 == null ? "" : row.bias === "LONG" && row.rs20 < 0 ? " It is lagging KSE-100 over 20 sessions." : row.bias === "SHORT" && row.rs20 > 0 ? " It is still beating KSE-100, so the short is against relative strength." : "";
  const invalid =
    row.stop == null ? "" : row.bias === "SHORT" ? ` The idea is invalid on a daily close above ${formatPx(row.stop)}.` : ` The idea is invalid on a daily close below ${formatPx(row.stop)}.`;
  return `${row.symbol} scores ${row.score}/100, checklist score ${row.grade}, as a ${side}. ${weekly}. ${impulse} ${rsi}${adx} ${place} ${base}${vol}${high}${plan}${room}${circuit}${index}${invalid}`;
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, width: number) {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width > width && line) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function downloadScanJpeg(row: ScanRow, chart: ChartModel | null) {
  const note = technicalNote(row);
  const canvas = document.createElement("canvas");
  canvas.width = 1400;
  canvas.height = 1700;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#f3f6f5";
  ctx.fillRect(0, 0, 1400, 1700);
  ctx.fillStyle = "#0e3848";
  ctx.fillRect(0, 0, 1400, 168);
  ctx.fillStyle = "#e7d3a2";
  ctx.font = "600 18px sans-serif";
  ctx.fillText(row.sector || "SCANNER", 48, 48);
  ctx.fillStyle = "#ffffff";
  ctx.font = "700 52px sans-serif";
  ctx.fillText(row.symbol, 48, 108);
  const symbolWidth = ctx.measureText(row.symbol).width;
  ctx.font = "500 28px sans-serif";
  ctx.fillText(formatPx(row.close), 48 + symbolWidth + 24, 108);
  ctx.font = "600 26px sans-serif";
  ctx.fillText(`${row.bias === "NONE" ? "Flat" : row.bias}  ·  ${row.score}/100  ·  Checklist score ${row.grade}`, 48, 148);
  ctx.font = "400 18px sans-serif";
  ctx.fillText(row.name, 900, 100);

  const chips: [string, string][] = [
    ["Entry", row.entry == null ? "Not given" : formatPx(row.entry)],
    ["Stop", row.stop == null ? "Not given" : formatPx(row.stop)],
    ["TP1", row.tp1 == null ? "Not given" : formatPx(row.tp1)],
    ["TP2", row.tp2 == null ? "Not given" : formatPx(row.tp2)],
    ["TP3", row.tp3 == null ? "Not given" : formatPx(row.tp3)],
    ["R", row.rToLevel == null ? "—" : `${formatR(row.rToLevel)}R`],
  ];
  chips.forEach(([label, value], index) => {
    const x = 40 + (index % 6) * 226;
    const y = 196;
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#d5e0e3";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, 210, 86, 16);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#5c6e76";
    ctx.font = "600 15px sans-serif";
    ctx.fillText(label, x + 16, 228);
    ctx.fillStyle = "#10242c";
    ctx.font = "700 22px monospace";
    ctx.fillText(value, x + 16, 260);
  });

  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.roundRect(40, 306, 860, 420, 18);
  ctx.fill();
  ctx.strokeStyle = "#d5e0e3";
  ctx.stroke();
  ctx.fillStyle = "#10242c";
  ctx.font = "700 20px sans-serif";
  ctx.fillText("Price", 64, 342);
  const bars = chart?.bars.slice(-48) ?? [];
  if (bars.length > 2) {
    const highs = bars.map((bar) => bar.high);
    const lows = bars.map((bar) => bar.low);
    const min = Math.min(...lows);
    const max = Math.max(...highs);
    const span = max - min || 1;
    const left = 64;
    const top = 364;
    const width = 812;
    const height = 330;
    const slot = width / bars.length;
    bars.forEach((bar, index) => {
      const x = left + index * slot + slot / 2;
      const y = (price: number) => top + ((max - price) / span) * height;
      const up = bar.close >= bar.open;
      ctx.strokeStyle = up ? "#0d7a4b" : "#c43142";
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.moveTo(x, y(bar.high));
      ctx.lineTo(x, y(bar.low));
      ctx.stroke();
      const body = Math.max(2, Math.abs(y(bar.open) - y(bar.close)));
      ctx.fillRect(x - Math.max(2, slot * 0.28), Math.min(y(bar.open), y(bar.close)), Math.max(4, slot * 0.56), body);
    });
  } else {
    ctx.fillStyle = "#5c6e76";
    ctx.font = "400 18px sans-serif";
    ctx.fillText("Chart is saved with the next scan.", 64, 400);
  }

  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.roundRect(920, 306, 440, 420, 18);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#10242c";
  ctx.font = "700 20px sans-serif";
  ctx.fillText("Score", 944, 342);
  row.parts.forEach((part, index) => {
    const y = 378 + index * 42;
    ctx.fillStyle = "#5c6e76";
    ctx.font = "500 16px sans-serif";
    ctx.fillText(part.label, 944, y);
    ctx.fillStyle = "#10242c";
    ctx.font = "600 16px monospace";
    ctx.fillText(`${part.points}/${part.max}`, 1260, y);
    ctx.fillStyle = "#e6eef0";
    ctx.fillRect(944, y + 10, 360, 8);
    ctx.fillStyle = "#0f6e78";
    ctx.fillRect(944, y + 10, part.max ? (part.points / part.max) * 360 : 0, 8);
  });

  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.roundRect(40, 750, 1320, 820, 18);
  ctx.fill();
  ctx.strokeStyle = "#d5e0e3";
  ctx.stroke();
  ctx.fillStyle = "#10242c";
  ctx.font = "700 22px sans-serif";
  ctx.fillText("Technical note", 64, 792);
  ctx.font = "400 22px sans-serif";
  ctx.fillStyle = "#24343c";
  const lines = wrapLines(ctx, note, 1260);
  lines.forEach((line, index) => ctx.fillText(line, 64, 840 + index * 34));
  ctx.fillStyle = "#5c6e76";
  ctx.font = "400 16px sans-serif";
  ctx.fillText("Scanner output, not financial advice.", 64, 1648);
  const link = document.createElement("a");
  link.href = canvas.toDataURL("image/jpeg", 0.92);
  link.download = `${row.symbol}-setup.jpg`;
  link.click();
}

function DetailSheet({
  row,
  chart,
  onClose,
}: {
  row: ScanRow;
  chart: ChartModel;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-y-0 right-0 z-40 w-full overflow-y-auto border-l border-line bg-bg lg:max-w-lg">
      <div className="mx-auto max-w-3xl px-3 py-3 sm:px-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs text-muted">{row.sector}</p>
            <h2 className="text-lg font-semibold">
              {row.symbol}
              {row.name !== row.symbol ? <span className="font-normal text-muted"> {row.name}</span> : null}
            </h2>
            <p className="mt-1 text-sm">
              <span className={row.bias === "LONG" ? "text-up" : row.bias === "SHORT" ? "text-down" : "text-muted"}>
                {row.bias === "NONE" ? "Flat" : row.bias}
              </span>
              <span className="mx-2 text-muted">·</span>
              Score {row.score}
              {row.scoreV2 != null ? ` · V2 ${row.scoreV2}` : ""}
              <span className="mx-2 text-muted">·</span>
              <span title="Sharton ki ginti hai, jeet ki probability nahi.">Checklist score {row.grade}</span>
              {row.gradeV2 ? ` / ${row.gradeV2}` : ""}
            </p>
            <QualityBadges row={row} />
          </div>
          <button type="button" className={btn} onClick={onClose} aria-label="Close detail">
            <X className="size-4" aria-hidden="true" />
            Close
          </button>
        </div>
        <p className="mt-2 text-xs text-accent">{DISCLAIMER}</p>
        <div className="mt-3 overflow-hidden rounded-md border border-line">
          <PriceChart model={chart} />
        </div>
        <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
          <li className="text-accent">EMA 13</li>
          <li className="text-up">EMA 50</li>
          <li className="text-impulse">EMA 100</li>
          <li>EMA 200</li>
          <li>VWAP dashed</li>
          <li className="text-up">Demand</li>
          <li className="text-down">Supply</li>
        </ul>
        {row.triggered ? (
          <p className="mt-3 text-sm text-accent">The last close is already through the entry stop. Treat the level as potentially filled.</p>
        ) : null}
        <dl className="mt-4 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          <Stat label="Entry" value={formatPx(row.entry)} />
          <Stat label="Stop" value={formatPx(row.stop)} />
          <Stat label="TP1" value={formatPx(row.tp1)} />
          <Stat label="TP2" value={formatPx(row.tp2)} />
          <Stat label="TP3" value={formatPx(row.tp3)} />
          <Stat label="R" value={formatPx(row.risk)} />
          <Stat
            label="Next level"
            value={row.nextLevel == null ? "—" : `${formatPx(row.nextLevel)} ${row.nextLevelLabel ?? ""}`}
          />
          <Stat label="R to level" value={formatR(row.rToLevel)} warn={row.rToLevel != null && row.rToLevel < 1} />
          <Stat label="20d avg vol" value={formatInt(row.avgVolume20)} />
          <Stat label="Vol × 20d" value={row.volMultiple == null ? "—" : `${formatR(row.volMultiple)}×`} />
          <Stat label="Up/down vol" value={row.upDownVolume == null ? "—" : formatR(row.upDownVolume)} />
          <Stat label="OBV slope" value={row.obvSlope == null ? "—" : row.obvSlope > 0 ? "Up" : row.obvSlope < 0 ? "Down" : "Flat"} />
          <Stat label="RS rank" value={row.rs20Rank == null ? "—" : formatR(row.rs20Rank)} />
          <Stat label="Sector RS" value={row.sectorRs20 == null ? "—" : formatR(row.sectorRs20)} />
          <Stat label="Fresh demand" value={row.freshDemand == null ? "—" : String(row.freshDemand)} />
          <Stat label="Buy-side pool" value={formatPx(row.buySide)} />
          <Stat label="Sell-side pool" value={formatPx(row.sellSide)} />
          <Stat
            label="Closer pool"
            value={
              row.liquidityDist == null
                ? "—"
                : `${row.liquiditySide === "above" ? "Above" : "Below"} ${formatR(row.liquidityDist)}%`
            }
            warn={row.liquidityDist != null && row.liquidityDist <= 1.5}
          />
          <Stat label="52w high" value={formatPx(row.high52)} />
          <Stat label="52w low" value={formatPx(row.low52)} />
          <Stat
            label="Off 52w high"
            value={row.distHigh52 == null ? "—" : `${formatR(row.distHigh52)}%`}
            warn={row.distHigh52 != null && row.distHigh52 <= 3}
          />
          <Stat label="RSI 14" value={row.rsi == null ? "—" : formatR(row.rsi)} warn={row.rsi != null && row.rsi >= 70} />
          <Stat label="ADX 14" value={row.adx == null ? "—" : formatR(row.adx)} />
          <Stat label="Pivot" value={formatPx(row.pivot)} />
          <Stat label="R1" value={formatPx(row.r1)} />
          <Stat label="S1" value={formatPx(row.s1)} />
          <Stat label="Bear power" value={formatPx(row.bearPower)} />
          <Stat label="Bull power" value={formatPx(row.bullPower)} />
          <Stat
            label="RS vs KSE-100"
            value={row.rs20 == null ? "—" : `${row.rs20 > 0 ? "+" : ""}${formatR(row.rs20)}%`}
            warn={row.rs20 != null && row.rs20 < 0}
          />
        </dl>
        <h3 className="mt-5 text-sm font-semibold">Score breakdown</h3>
        <ul className="mt-2 divide-y divide-line rounded-md border border-line">
          {row.parts.map((part) => (
            <li key={part.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className={part.points > 0 ? "text-fg" : "text-muted"}>{part.label}</span>
              <span className="font-mono text-xs">
                {part.points}/{part.max}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs leading-5 text-muted">
          Technical note. Bear power is the low minus EMA 13. Bull power is the high minus EMA 13. A long scores 15 when bear power is below zero and rising, or 5 when it is only below zero. A short scores 15 when bull power is above zero and falling, or 5 when it is only above zero. The other side is shown, but only the side that matches the bias is added to the total.
        </p>
      </div>
    </div>
  );
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="rounded-md border border-line bg-surface px-3 py-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`mt-1 font-mono text-sm ${warn ? "text-down" : "text-fg"}`}>{value}</dd>
    </div>
  );
}

function SettingsDialog({
  value,
  busy,
  onClose,
  onApply,
}: {
  value: Settings;
  busy: boolean;
  onClose: () => void;
  onApply: (next: Settings) => void;
}) {
  const [draft, setDraft] = useState(value);
  const setNum = (key: keyof Settings, raw: string) => {
    setDraft({ ...draft, [key]: Number(raw) });
  };
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 p-3 sm:items-center">
      <form
        className="w-full max-w-lg rounded-md border border-line bg-surface p-4"
        onSubmit={(event) => {
          event.preventDefault();
          onApply(draft);
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold">Settings</h2>
          <button type="button" className={btn} onClick={onClose}>
            Close
          </button>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="block text-xs text-muted">
            Min 20-day average volume. 0 keeps every share.
            <input className={`${field} mt-1`} type="number" min={0} value={draft.minAvgVolume} onChange={(event) => setNum("minAvgVolume", event.target.value)} />
          </label>
          <label className="block text-xs text-muted">
            Min price (PKR)
            <input className={`${field} mt-1`} type="number" min={0} step="0.01" value={draft.minPrice} onChange={(event) => setNum("minPrice", event.target.value)} />
          </label>
          <label className="block text-xs text-muted">
            Capital (PKR)
            <input className={`${field} mt-1`} type="number" min={1} value={draft.capital} onChange={(event) => setNum("capital", event.target.value)} />
          </label>
          <label className="block text-xs text-muted">
            Risk %
            <input className={`${field} mt-1`} type="number" min={0.1} max={100} step="0.1" value={draft.riskPct} onChange={(event) => setNum("riskPct", event.target.value)} />
          </label>
          <label className="block text-xs text-muted sm:col-span-2">
            Lot size
            <input className={`${field} mt-1`} type="number" min={1} step={1} value={draft.lotSize} onChange={(event) => setNum("lotSize", event.target.value)} />
          </label>
        </div>
        <p className="mt-3 text-xs text-muted">
          Shares = min(capital × risk% / R, capital / entry), rounded down to the lot. Long only stays on the scanner bar. {DISCLAIMER}.
        </p>
        <button type="submit" className={`${btnAccent} mt-4 w-full`} disabled={busy}>
          {busy ? "Wait for the scan" : "Apply"}
        </button>
      </form>
    </div>
  );
}

type LiveRow = LiveQuote & { score: number | null; bias: ScanRow["bias"] | null };

function withScanMeta(items: LiveQuote[], closes: ScanRow[], model: "v1" | "v2" = "v1"): LiveRow[] {
  const known = new Map<string, ScanRow>();
  for (const row of closes) {
    known.set(row.symbol, row);
    if (row.symbol.endsWith("XD") && row.symbol.length > 2) known.set(row.symbol.slice(0, -2), row);
  }
  return items.map((item) => {
    const extra = known.get(item.symbol);
    return {
      ...item,
      name: extra?.name && extra.name !== item.symbol ? extra.name : item.name,
      sector: extra?.sector || item.sector,
      score: extra ? shownScore(extra, model) : null,
      bias: extra ? extra.bias : null,
    };
  });
}

function ShariahMark() {
  return (
    <svg viewBox="0 0 16 16" className="size-3.5 shrink-0" role="img" aria-label="Shariah">
      <path fill="#148f4a" d="M3.1 14V7.1h1.35V14H3.1z" />
      <path fill="#148f4a" d="M2.85 7.15c.35-1.15.75-1.55.85-2.35.12.8.5 1.2.9 2.35H2.85z" />
      <path fill="#148f4a" d="M8.15 2.15c.15.7.45 1.15.95 1.4-.5.2-.8.7-.95 1.35-.15-.65-.45-1.15-.95-1.35.5-.25.8-.7.95-1.4z" />
      <path fill="#148f4a" d="M8.15 4.15c1.85 0 3.2 1.25 3.2 2.9V7.6H4.95v-.55c0-1.65 1.35-2.9 3.2-2.9z" />
      <path fill="#148f4a" d="M4.7 7.7h7.5V14H4.7z" />
      <path fill="#e7f6ec" d="M7.15 10.15h2V14h-2z" />
    </svg>
  );
}

function CapMark() {
  return (
    <svg viewBox="0 0 16 16" className="size-4 shrink-0" role="img" aria-label="Upper cap, daily high limit">
      <title>Upper cap. The price is at the daily high limit.</title>
      <path fill="#148f4a" d="M1.6 9.2c2.4-3.2 10.4-3.2 12.8 0 .25.35 0 .9-.45.9H2.05c-.45 0-.7-.55-.45-.9z" />
      <path fill="#0f7a40" d="M2.8 10.1h10.4v1.15c0 .95-2.3 2.05-5.2 2.05s-5.2-1.1-5.2-2.05z" />
      <path fill="#148f4a" d="M13.4 8.2l1.8.7-.25 1.15-1.75-.45z" />
    </svg>
  );
}

function LockMark() {
  return (
    <svg viewBox="0 0 16 16" className="size-4 shrink-0" role="img" aria-label="Lower lock, daily low limit">
      <title>Lower lock. The price is at the daily low limit.</title>
      <rect x="3.1" y="7" width="9.8" height="7" rx="1.5" fill="#d23b4a" />
      <path d="M5.1 7V5.1a2.9 2.9 0 0 1 5.8 0V7" fill="none" stroke="#d23b4a" strokeWidth="1.7" />
      <circle cx="8" cy="10.3" r="1.05" fill="#fff5f6" />
    </svg>
  );
}

function circuitSide(item: { previous: number; price: number; high: number | null; low: number | null; changePct: number }) {
  if (!(item.previous > 0)) return null;
  const width = circuitFor(karachiStamp().ymd, item.previous);
  const slack = Math.max(0.01, item.previous * 0.001);
  const atHigh = item.high != null && item.price >= item.high - 0.009 && item.price >= item.previous + width - slack;
  const atLow = item.low != null && item.price <= item.low + 0.009 && item.price <= item.previous - width + slack;
  if (atHigh) return "cap" as const;
  if (atLow) return "lock" as const;
  return null;
}

function plainName(name: string) {
  return name.replace(/&/gi, "&");
}

const JUMPS = [
  ["rsi", "RSI chart"],
  ["price", "Price"],
  ["zone", "Demand zone"],
  ["scan", "Scanner"],
  ["elder", "Elder"],
  ["abcd", "ABCD"],
  ["desk", "Swing desk"],
] as const;

function JumpMenu({ symbol, onJump }: { symbol: string; onJump: (symbol: string, dest: (typeof JUMPS)[number][0]) => void }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="jump-sum" aria-label={`View options for ${symbol}`} onClick={(event) => event.stopPropagation()}><MoreHorizontal size={18} aria-hidden="true" /></button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="jump-dropdown" align="end" sideOffset={6} collisionPadding={8} onClick={(event) => event.stopPropagation()}>
          <DropdownMenu.Label className="jump-dropdown-label"><span>Open view</span><strong>{symbol}</strong></DropdownMenu.Label>
          {JUMPS.map(([dest, label]) => (
            <DropdownMenu.Item key={dest} className="jump-dropdown-item" onSelect={() => onJump(symbol, dest)}>
              <span>{label}</span><ArrowUpRight size={15} aria-hidden="true" />
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function bookSide(book: BookQuote | null, side: "bid" | "ask") {
  if (!book) return "…";
  const price = side === "bid" ? book.bid : book.ask;
  const qty = side === "bid" ? book.bidQty : book.askQty;
  if (price == null) return "—";
  return qty == null ? formatPx(price) : `${formatPx(price)} · ${formatInt(qty)}`;
}

function circuitBand(previous: number, book: BookQuote | null) {
  const width = previous > 0 ? circuitFor(karachiStamp().ymd, previous) : 0;
  const lower = book?.lowerLock ?? (width > 0 ? previous - width : null);
  const upper = book?.upperLock ?? (width > 0 ? previous + width : null);
  if (lower == null || upper == null) return book ? "—" : "…";
  return `${formatPx(lower)} – ${formatPx(upper)}`;
}

function weekPx(book: BookQuote | null, value: number | null | undefined) {
  if (!book) return "…";
  return value != null && value > 0 ? formatPx(value) : "—";
}

function LiveBoard({
  board,
  busy,
  error,
  query,
  sector,
  closes,
  benchmark,
  barsFor,
  ensureBars,
  kmi,
  picked,
  onPick,
  onJump,
  scoreModel = "v1",
  misses = [],
  missNote = "",
  scanning = false,
  onRescan,
}: {
  board: { sessionOpen: boolean; at: number; items: LiveQuote[] } | null;
  busy: boolean;
  error: string | null;
  query: string;
  sector: string;
  closes: ScanRow[];
  benchmark: string;
  barsFor: (symbol: string) => Bar[] | null;
  ensureBars: (symbol: string) => Promise<Bar[]>;
  kmi: ReadonlySet<string>;
  picked: string | null;
  onPick: (symbol: string | null) => void;
  onJump: (symbol: string, dest: "rsi" | "zone" | "scan" | "elder" | "abcd" | "desk" | "price" | "m15") => void;
  scoreModel?: "v1" | "v2";
  misses?: MissedShare[];
  missNote?: string;
  scanning?: boolean;
  onRescan?: () => void;
}) {
  const [bars, setBars] = useState<Bar[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: "volume" | "score" | "changePct"; dir: "asc" | "desc" }>({ key: "volume", dir: "desc" });
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [book, setBook] = useState<BookQuote | null>(null);
  const quotes = useMemo(() => withScanMeta(board?.items ?? [], closes, scoreModel), [board, closes, scoreModel]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = quotes.filter((item) => (sector === "ALL" || item.sector === sector) && (!q || `${item.symbol} ${item.name} ${item.sector}`.toLowerCase().includes(q)));
    const group = (bias: LiveRow["bias"], dir: "asc" | "desc") => {
      if (bias === "LONG") return dir === "desc" ? 0 : 1;
      if (bias === "SHORT") return dir === "desc" ? 1 : 0;
      return 2;
    };
    rows.sort((a, b) => {
      if (sort.key === "score") {
        const delta = group(a.bias, sort.dir) - group(b.bias, sort.dir);
        return delta || b.volume - a.volume || a.symbol.localeCompare(b.symbol);
      }
      const av = sort.key === "volume" ? a.volume : a.changePct;
      const bv = sort.key === "volume" ? b.volume : b.changePct;
      const delta = sort.dir === "desc" ? bv - av : av - bv;
      return delta || b.volume - a.volume || a.symbol.localeCompare(b.symbol);
    });
    return rows;
  }, [quotes, query, sector, sort]);
  const scoreShown = shown.some((item) => item.score != null);
  const pickedQuote = quotes.find((item) => item.symbol === picked) ?? null;
  const toggleSort = (key: "volume" | "score" | "changePct") => {
    setSort((current) => (current.key === key ? { key, dir: current.dir === "desc" ? "asc" : "desc" } : { key, dir: "desc" }));
  };

  useEffect(() => {
    if (!picked) return;
    let stop = false;
    const cached = barsFor(picked);
    if (cached) {
      setBars(cached);
      setLoading(false);
      setLoadError(null);
      return;
    }
    setBars(null);
    setLoading(true);
    setLoadError(null);
    void ensureBars(picked)
      .then((next) => {
        if (stop) return;
        setBars(next);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (stop) return;
        setLoadError(err instanceof Error ? err.message : "Daily history did not load.");
        setLoading(false);
      });
    return () => {
      stop = true;
    };
  }, [picked]);

  useEffect(() => {
    if (!openRow) {
      setBook(null);
      return;
    }
    let stop = false;
    setBook(null);
    void getBookQuotes({ data: { symbols: [openRow] } })
      .then((result) => {
        if (!stop) setBook(result.quotes.find((quote) => quote.symbol === openRow) ?? result.quotes[0] ?? null);
      })
      .catch(() => {
        if (!stop) setBook(null);
      });
    return () => {
      stop = true;
    };
  }, [openRow]);

  const sortMark = (key: "volume" | "score" | "changePct") => {
    if (sort.key !== key) return null;
    return <span className="font-mono text-[12px] text-accent" aria-hidden="true">{sort.dir === "desc" ? "▼" : "▲"}</span>;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div className={`${pickedQuote ? "hidden" : "w-full flex-1"} scanner-table-wrap live-grid min-h-0 overflow-auto`}>
        {error ? <p className="state-error">{error}</p> : null}
        {shown.length === 0 ? (
          error ? null : busy ? (
            <div className="live-skel" aria-busy="true" aria-label="Loading prices">
              {Array.from({ length: 8 }, (_, index) => <span key={index} />)}
            </div>
          ) : <p className="state-empty">No prices match.</p>
        ) : (
          <table className={`live-table w-full border-collapse text-left text-xs${scoreShown ? "" : " is-noscore"}`}>
            <colgroup>
              <col className="sym" />
              <col className="px" />
              <col className="chg" />
              <col className="num" />
              <col className="num" />
              <col className="num" />
              <col className="num" />
              <col className="num" />
              {scoreShown ? <col className="num score" /> : null}
              <col className="view" />
            </colgroup>
            <thead className="sticky top-0 z-20 bg-surface text-muted">
              <tr>
                <th className="th-lab is-text sticky left-0 z-30 px-2 py-2">Symbol</th>
                <th className="th-lab is-num px-2 py-2">Price</th>
                <th className="th-lab is-num px-2 py-2">
                  <button type="button" className="inline-flex items-center gap-1 hover:text-fg" title="Sort by change" onClick={() => toggleSort("changePct")}>
                    Change
                    {sortMark("changePct")}
                  </button>
                </th>
                <th className="th-lab is-num px-2 py-2">
                  <button type="button" className="inline-flex items-center gap-1 hover:text-fg" title="Sort by volume" onClick={() => toggleSort("volume")}>
                    Volume
                    {sortMark("volume")}
                  </button>
                </th>
                <th className="th-lab is-num px-2 py-2">Last close</th>
                <th className="th-lab is-num px-2 py-2">Open</th>
                <th className="th-lab is-num px-2 py-2">High</th>
                <th className="th-lab is-num px-2 py-2">Low</th>
                {scoreShown ? (
                <th className="th-lab is-num px-2 py-2">
                  <button type="button" className="inline-flex items-center gap-1 hover:text-fg" title="Checklist score from the last scan. The tint is the score band, not the price." onClick={() => toggleSort("score")}>
                    Checklist score
                    {sortMark("score")}
                  </button>
                </th>
                ) : null}
                <th className="th-lab is-text w-16 px-2 py-2">View</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((item) => {
                const up = item.change > 0;
                const down = item.change < 0;
                const active = picked === item.symbol;
                const cell = "px-2 py-1.5 align-middle";
                const scoreTone = item.score == null ? "score-low" : item.score >= 60 ? "score-high" : item.score >= 45 ? "score-mid" : "score-low";
                const scoreBand = item.score == null ? "No score" : item.score >= 60 ? "High band" : item.score >= 45 ? "Mid band" : "Low band";
                const biasText = item.bias === "LONG" ? "Long bias" : item.bias === "SHORT" ? "Short bias" : "No bias";
                const chip = up ? "chg-up" : down ? "chg-down" : "chg-flat";
                const range = item.high != null && item.low != null && item.high > item.low ? Math.min(100, Math.max(0, ((item.price - item.low) / (item.high - item.low)) * 100)) : null;
                return (
                  <tr
                    key={item.symbol}
                    className={`cursor-pointer ${active ? "is-picked" : ""} ${openRow === item.symbol ? "is-open" : ""} ${up ? "is-up" : down ? "is-down" : ""}`}
                    aria-expanded={openRow === item.symbol}
                    onClick={() => {
                      if (window.matchMedia("(max-width: 640px)").matches) {
                        setOpenRow((current) => (current === item.symbol ? null : item.symbol));
                        return;
                      }
                      onPick(picked === item.symbol ? null : item.symbol);
                    }}
                  >
                    <td className={`${cell} sticky left-0 z-10 bg-inherit`} data-label="Symbol">
                      <div className="flex min-w-0 items-center gap-2">
                        {item.logo ? (
                          <img
                            src={item.logo}
                            alt=""
                            className="size-7 shrink-0 rounded-full bg-surface-2 object-cover"
                            onError={(event) => {
                              event.currentTarget.style.display = "none";
                            }}
                          />
                        ) : (
                          <span className="logo-fallback" aria-hidden="true">{item.symbol.slice(0, 1)}</span>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="flex min-w-0 items-center gap-1 truncate font-medium">
                            <span className="sym-code truncate">{item.symbol}</span>
                            {kmi.has(item.symbol) ? <ShariahMark /> : null}
                            {circuitSide(item) === "cap" ? <CapMark /> : null}
                            {circuitSide(item) === "lock" ? <LockMark /> : null}
                          </p>
                          {item.name && item.name !== item.symbol ? <p className="sym-name truncate" title={plainName(item.name)}>{plainName(item.name)}</p> : null}
                          <div className="m-meta">
                            {range != null && item.low != null && item.high != null ? (
                              <span className="day-range" title={`Low ${formatPx(item.low)} – High ${formatPx(item.high)}`}>
                                <span className={up ? "is-high" : down ? "is-low" : ""} style={{ left: `${range}%` }} />
                              </span>
                            ) : null}
                            <span className="m-vol">Vol {formatVol(item.volume)}</span>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className={`${cell} num text-right font-mono tabular-nums`} data-label="Price">
                      <span className="px-main block">{formatPx(item.price)}</span>
                      <span className={`m-chg ${up ? "text-up" : down ? "text-down" : "text-muted"}`}>{signed(item.change)}</span>
                      <span className={`m-pill chg-chip ${chip}`}>{signed(item.changePct)}%</span>
                      {range != null && item.low != null && item.high != null ? (
                        <span className="day-range" title={`Low ${formatPx(item.low)} – High ${formatPx(item.high)}`}>
                          <span className={up ? "is-high" : down ? "is-low" : ""} style={{ left: `${range}%` }} />
                        </span>
                      ) : null}
                    </td>
                    <td className={`${cell} m-book text-right font-mono tabular-nums`} data-label="Bid">
                      <span className="text-up">{bookSide(openRow === item.symbol ? book : null, "bid")}</span>
                    </td>
                    <td className={`${cell} m-book text-right font-mono tabular-nums`} data-label="Ask">
                      <span className="text-down">{bookSide(openRow === item.symbol ? book : null, "ask")}</span>
                    </td>
                    <td className={`${cell} m-book text-right font-mono tabular-nums`} data-label="Circuit">
                      <span>{openRow === item.symbol ? circuitBand(item.previous, book) : "—"}</span>
                    </td>
                    <td className={`${cell} m-book text-right font-mono tabular-nums`} data-label="52w low">
                      <span>{weekPx(openRow === item.symbol ? book : null, book?.weekLow)}</span>
                    </td>
                    <td className={`${cell} m-book text-right font-mono tabular-nums`} data-label="52w high">
                      <span>{weekPx(openRow === item.symbol ? book : null, book?.weekHigh)}</span>
                    </td>
                    <td className={`${cell} text-right`} data-label="Change">
                      <span className={`chg-pair font-mono tabular-nums ${up ? "text-up" : down ? "text-down" : "text-muted"}`}>
                        <span>{signed(item.change)}</span>
                        <span className={`chg-chip ${chip}`}>{signed(item.changePct)}%</span>
                      </span>
                    </td>
                    <td className={`${cell} text-right font-mono tabular-nums`} data-label="Volume">{formatVol(item.volume)}</td>
                    <td className={`${cell} text-right font-mono tabular-nums`} data-label="Last close">{item.previous > 0 ? formatPx(item.previous) : "—"}</td>
                    <td className={`${cell} text-right font-mono tabular-nums`} data-label="Open">{item.open != null ? formatPx(item.open) : "—"}</td>
                    <td className={`${cell} text-right font-mono tabular-nums`} data-label="High">{item.high != null ? formatPx(item.high) : "—"}</td>
                    <td className={`${cell} text-right font-mono tabular-nums`} data-label="Low">{item.low != null ? formatPx(item.low) : "—"}</td>
                    {scoreShown ? (
                    <td className={`${cell} whitespace-nowrap text-right${item.score == null ? " is-empty" : ""}`} data-label="Score">
                      <span className="inline-flex items-center justify-end gap-1">
                        {item.bias ? (
                          <span className={`bias-mark ${item.bias === "LONG" ? "is-long" : item.bias === "SHORT" ? "is-short" : "is-flat"}`} title={biasText}>
                            {item.bias === "NONE" ? "FLAT" : item.bias}
                          </span>
                        ) : null}
                        <span className={`score-pill ${scoreTone}`} title={`${scoreBand}. ${biasText}. Tint is the score band, not the price.`}>{item.score == null ? "—" : item.score}</span>
                      </span>
                    </td>
                    ) : null}
                    <td className={`${cell} w-16`} data-label="View" onClick={(event) => event.stopPropagation()}>
                      <JumpMenu symbol={item.symbol} onJump={onJump} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <MissList note={missNote} misses={misses} scanning={scanning} onRescan={onRescan} />
      </div>
      {pickedQuote ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <div className="detail-nav">
        <div className="seg" role="tablist" aria-label="Open in">
          <button type="button" className="btn-secondary" onMouseDown={(event) => event.stopPropagation()} onClick={() => onJump(pickedQuote.symbol, "rsi")}>RSI chart</button>
          <button type="button" className="btn-secondary" onMouseDown={(event) => event.stopPropagation()} onClick={() => onJump(pickedQuote.symbol, "price")}>Price</button>
          <button type="button" className="btn-secondary" onMouseDown={(event) => event.stopPropagation()} onClick={() => onJump(pickedQuote.symbol, "zone")}>Demand zone</button>
          <button type="button" className="btn-secondary" onMouseDown={(event) => event.stopPropagation()} onClick={() => onJump(pickedQuote.symbol, "elder")}>Elder</button>
          <button type="button" className="btn-secondary" onMouseDown={(event) => event.stopPropagation()} onClick={() => onJump(pickedQuote.symbol, "abcd")}>ABCD</button>
          <button type="button" className="btn-secondary" onMouseDown={(event) => event.stopPropagation()} onClick={() => onJump(pickedQuote.symbol, "desk")}>Swing desk</button>
          <button type="button" className="btn-secondary" onMouseDown={(event) => event.stopPropagation()} onClick={() => onJump(pickedQuote.symbol, "m15")}>15 min</button>
          <button type="button" className="btn-secondary" onMouseDown={(event) => event.stopPropagation()} onClick={() => onJump(pickedQuote.symbol, "scan")}>Scanner</button>
        </div>
        <button type="button" className="icon-x" aria-label="Close" onClick={() => onPick(null)}>
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
          <div className="grid min-h-0 flex-1 items-start gap-3 overflow-auto p-3 lg:grid-cols-2">
            <DeskPanel
              item={pickedQuote}
              bars={bars}
              loading={loading}
              error={loadError}
              benchmark={benchmark}
              variant="live"
            />
            <LiveDayRail item={pickedQuote} bars={bars} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function MoverBoard({
  board,
  busy,
  error,
  side,
  query,
  sector,
  closes,
}: {
  board: { sessionOpen: boolean; items: LiveQuote[] } | null;
  busy: boolean;
  error: string | null;
  side: "gainer" | "loser";
  query: string;
  sector: string;
  closes: ScanRow[];
}) {
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const items = withScanMeta(board?.items ?? [], closes).filter((item) => {
      if (sector !== "ALL" && item.sector !== sector) return false;
      if (q && !`${item.symbol} ${item.name}`.toLowerCase().includes(q)) return false;
      return true;
    });
    items.sort((a, b) => (side === "gainer" ? b.changePct - a.changePct : a.changePct - b.changePct));
    return items.slice(0, 40);
  }, [board, side, query, sector, closes]);
  return (
    <div className="scanner-table-wrap min-h-0 flex-1 overflow-auto">
      {error ? <p className="px-4 py-2 text-sm text-down">{error}</p> : null}
      {rows.length === 0 ? (
        <p className="px-4 py-10 text-sm text-muted">{busy ? "Loading live movers." : "No live prices yet."}</p>
      ) : (
        <table className="mover-table w-full min-w-[36rem] border-collapse text-left text-xs">
          <thead className="sticky top-0 z-20 bg-surface text-muted">
            <tr>
              {["#", "Symbol", "Name", "Price", "Change", "Change %", "Volume"].map((label) => (
                <th key={label} className="whitespace-nowrap border-b border-line px-2 py-2 font-medium">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((item, index) => {
              const tone = item.changePct > 0 ? "text-up" : item.changePct < 0 ? "text-down" : "text-muted";
              return (
                <tr key={item.symbol}>
                  <td className="border-b border-line px-2 py-2 text-muted">{index + 1}</td>
                  <td className="border-b border-line px-2 py-2 font-medium">{item.symbol}</td>
                  <td className="border-b border-line px-2 py-2" title={item.name}>{item.name}</td>
                  <td className="border-b border-line px-2 py-2 text-right font-mono">{formatPx(item.price)}</td>
                  <td className={`border-b border-line px-2 py-2 text-right font-mono ${tone}`}>
                    {item.change > 0 ? "+" : ""}
                    {formatR(item.change)}
                  </td>
                  <td className={`border-b border-line px-2 py-2 text-right font-mono ${tone}`}>
                    {item.changePct > 0 ? "+" : ""}
                    {formatR(item.changePct)}%
                  </td>
                  <td className="border-b border-line px-2 py-2 text-right font-mono">{formatVol(item.volume)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function usePointRows() {
  const [items, setItems] = useState<PointRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    const pull = () => {
      void getPointBoard()
        .then((next) => {
          if (!stop) {
            setItems(next.items);
            setError(null);
          }
        })
        .catch((err: unknown) => {
          if (!stop) setError(err instanceof Error ? err.message : "Contributors did not load.");
        });
    };
    pull();
    const id = window.setInterval(pull, 60_000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, []);
  return { items, error };
}

function sectorPoints(items: PointRow[]): PointRow[] {
  const totals = new Map<string, number>();
  for (const item of items) totals.set(item.sector, (totals.get(item.sector) ?? 0) + item.points);
  return [...totals.entries()].map(([sector, points]) => ({ symbol: sector, points, sector }));
}

function PointBoard() {
  const { items, error } = usePointRows();
  const added = items.filter((row) => row.points > 0).reduce((sum, row) => sum + row.points, 0);
  const dragged = items.filter((row) => row.points < 0).reduce((sum, row) => sum + row.points, 0);
  const net = added + dragged;
  return (
    <div className="point-desk min-h-0 flex-1 overflow-auto bg-bg px-3 py-3 sm:px-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold tracking-[0.14em] text-accent">KSE-100</p>
          <h2 className="text-2xl font-semibold text-fg">Point contributors</h2>
          <p className="mt-1 text-xs text-muted">Who added and who dragged the index. Refreshed about once a minute.</p>
        </div>
        <div className="flex gap-2">
          <Chip label="Added" value={`+${formatR(added)}`} tone="up" />
          <Chip label="Dragged" value={formatR(dragged)} tone="down" />
          <Chip label="Net" value={`${net > 0 ? "+" : ""}${formatR(net)}`} tone={net >= 0 ? "up" : "down"} />
        </div>
      </div>
      {error ? <p className="mt-3 text-sm text-down">{error}</p> : null}
      {items.length === 0 && !error ? <p className="mt-6 text-sm text-muted">Loading KSE-100 contributors.</p> : null}
      <div className="mt-4 grid items-start gap-3 lg:grid-cols-2">
        <PointColumn title="Stocks" rows={items} />
        <PointColumn title="Sectors" rows={sectorPoints(items)} />
      </div>
    </div>
  );
}

function Chip({ label, value, tone }: { label: string; value: string; tone: "up" | "down" }) {
  const skin = tone === "up" ? "border-[#b7ddd2] tint-up text-up" : "border-[#f0c2c8] tint-down text-down";
  return (
    <div className={`rounded-xl border px-3 py-2 ${skin}`}>
      <p className="text-xs font-semibold tracking-wide opacity-80">{label}</p>
      <p className="font-mono text-sm font-semibold">{value}</p>
    </div>
  );
}

function PointColumn({ title, rows }: { title: string; rows: PointRow[] }) {
  const gainers = rows.filter((item) => item.points > 0).sort((a, b) => b.points - a.points).slice(0, 8);
  const losers = rows.filter((item) => item.points < 0).sort((a, b) => a.points - b.points).slice(0, 8);
  return (
    <section className="min-w-0 rounded-2xl border border-[#d5e0e3] bg-white p-4 shadow-sm">
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      <div className="mt-3 grid gap-4">
        {gainers.length > 0 ? <PointGroup title="Added" rows={gainers} tone="up" /> : null}
        {losers.length > 0 ? <PointGroup title="Dragged" rows={losers} tone="down" /> : null}
      </div>
    </section>
  );
}

function PointGroup({ title, rows, tone }: { title: string; rows: PointRow[]; tone: "up" | "down" }) {
  const max = Math.max(...rows.map((row) => Math.abs(row.points)), 1);
  const ink = tone === "up" ? "text-up" : "text-down";
  const bar = tone === "up" ? "bg-up" : "bg-down";
  return (
    <div>
      <h4 className={`text-xs font-semibold tracking-wide ${ink}`}>{title}</h4>
      <ol className="mt-2 grid gap-2">
        {rows.map((row, index) => (
          <li key={row.symbol} className="grid grid-cols-[1.4rem_1fr] items-center gap-2">
            <span className="font-mono text-xs text-muted">{index + 1}</span>
            <div className="min-w-0">
              <div className="mb-1 flex items-baseline justify-between gap-2">
                <span className="truncate text-sm font-semibold text-fg">{row.symbol}</span>
                <span className={`font-mono text-xs ${ink}`}>
                  {tone === "up" ? "+" : ""}
                  {formatR(row.points)}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
                <div className={`h-full rounded-full ${bar}`} style={{ width: `${Math.max(6, (Math.abs(row.points) / max) * 100)}%` }} />
              </div>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

type HeatTile = { symbol: string; points: number; x: number; y: number; w: number; h: number };

function splitHeat(rows: PointRow[], x: number, y: number, w: number, h: number, out: HeatTile[]) {
  if (rows.length === 0 || w <= 0.2 || h <= 0.2) return;
  if (rows.length === 1) {
    out.push({ symbol: rows[0].symbol, points: rows[0].points, x, y, w, h });
    return;
  }
  const weight = (row: PointRow) => Math.abs(row.points);
  const total = rows.reduce((sum, row) => sum + weight(row), 0) || 1;
  let acc = 0;
  let split = 1;
  for (let i = 0; i < rows.length - 1; i++) {
    acc += weight(rows[i]);
    split = i + 1;
    if (acc >= total / 2) break;
  }
  const left = rows.slice(0, split);
  const right = rows.slice(split);
  const share = left.reduce((sum, row) => sum + weight(row), 0) / total;
  if (w >= h) {
    const lw = w * share;
    splitHeat(left, x, y, lw, h, out);
    splitHeat(right, x + lw, y, w - lw, h, out);
  } else {
    const lh = h * share;
    splitHeat(left, x, y, w, lh, out);
    splitHeat(right, x, y + lh, w, h - lh, out);
  }
}

function heatFill(points: number, max: number) {
  const t = Math.min(1, Math.abs(points) / (max || 1));
  if (points >= 0) return `hsl(152 62% ${42 - t * 16}%)`;
  return `hsl(354 70% ${46 - t * 16}%)`;
}

function HeatmapBoard() {
  const { items, error } = usePointRows();
  const tiles = useMemo(() => {
    const ranked = [...items].sort((a, b) => Math.abs(b.points) - Math.abs(a.points)).slice(0, 100);
    const out: HeatTile[] = [];
    splitHeat(ranked, 0, 0, 100, 100, out);
    return out;
  }, [items]);
  const max = Math.max(...tiles.map((tile) => Math.abs(tile.points)), 1);
  return (
    <div className="flex min-h-0 flex-1 flex-col px-3 py-3 sm:px-4">
      <h2 className="text-lg font-semibold">KSE-100 Heatmap</h2>
      <p className="mt-1 text-xs text-muted">Size is index points. Green adds, red subtracts.</p>
      {error ? <p className="mt-3 text-sm text-down">{error}</p> : null}
      {tiles.length === 0 && !error ? <p className="mt-6 text-sm text-muted">Loading the heatmap.</p> : null}
      <div className="relative mt-3 min-h-[28rem] flex-1 overflow-hidden rounded-md border border-line">
        {tiles.map((tile) => (
          <div
            key={tile.symbol}
            className="absolute flex items-center justify-center overflow-hidden border border-bg/30 text-white"
            style={{
              left: `${tile.x}%`,
              top: `${tile.y}%`,
              width: `${tile.w}%`,
              height: `${tile.h}%`,
              background: heatFill(tile.points, max),
            }}
            title={`${tile.symbol} ${tile.points > 0 ? "+" : ""}${formatR(tile.points)}`}
          >
            {tile.w > 4.5 && tile.h > 7 ? (
              <div className="px-0.5 text-center leading-tight">
                <p className="truncate text-xs font-semibold">{tile.symbol}</p>
                {tile.h > 11 ? <p className="font-mono text-xs">{tile.points > 0 ? "+" : ""}{formatR(tile.points)}</p> : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
