export const FLOW_HEADS = ["F.Corp", "F.Ind", "Ovs.Pak", "Total", "Ind", "Cos", "Banks", "NBFCs", "M.Funds", "Others", "Brokers", "Ins."] as const;

const CLIENTS = [
  "foreignCorporates",
  "foreignIndividuals",
  "overseasPakistanis",
  "individuals",
  "companies",
  "banksDfis",
  "nbfcs",
  "mutualFunds",
  "otherOrganizations",
  "brokers",
  "insurance",
] as const;

const SECTORS: { key: string; label: string }[] = [
  { key: "cement", label: "Cement" },
  { key: "commercial-banks", label: "Banks" },
  { key: "fertilizer", label: "Fertilizer" },
  { key: "food", label: "Food & Personal" },
  { key: "oil-gas-exploration", label: "E&Ps" },
  { key: "oil-gas-marketing", label: "OMCs" },
  { key: "power", label: "Power" },
  { key: "technology", label: "Tech & Comm." },
  { key: "textile", label: "Textile Comp." },
  { key: "other", label: "Others" },
];

export type FlowLine = {
  label: string;
  usd: number[];
};

export type FipiBook = {
  asOf: string;
  titleDate: string;
  net: number[];
  sectors: FlowLine[];
  cumulative: FlowLine[];
  source: string;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function sliceJsonArray(text: string, start: number): string | null {
  if (text[start] !== "[") return null;
  let depth = 0;
  let quote = false;
  let escape = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') quote = false;
      continue;
    }
    if (ch === '"') quote = true;
    else if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function clientUsd(clients: Record<string, unknown> | null): number[] {
  return CLIENTS.map((key) => {
    const row = asRecord(clients?.[key]);
    return typeof row?.usd === "number" && Number.isFinite(row.usd) ? row.usd : 0;
  });
}

function sectorLines(matrix: unknown): FlowLine[] {
  const sums = new Map<string, number[]>();
  if (!Array.isArray(matrix)) return [];
  for (const item of matrix) {
    const row = asRecord(item);
    if (!row || typeof row.client !== "string" || typeof row.sector !== "string") continue;
    const idx = CLIENTS.indexOf(row.client as (typeof CLIENTS)[number]);
    if (idx < 0) continue;
    const usd = typeof row.usd === "number" && Number.isFinite(row.usd) ? row.usd : 0;
    let bucket = sums.get(row.sector);
    if (!bucket) {
      bucket = Array.from({ length: CLIENTS.length }, () => 0);
      sums.set(row.sector, bucket);
    }
    bucket[idx] += usd;
  }
  if (sums.size === 0) return [];
  const known = new Set(SECTORS.map((sector) => sector.key));
  const lines = SECTORS.map((sector) => ({
    label: sector.label,
    usd: sums.get(sector.key) ?? Array.from({ length: CLIENTS.length }, () => 0),
  }));
  for (const [key, usd] of sums) {
    if (known.has(key)) continue;
    lines.push({ label: key.replace(/-/g, " "), usd });
  }
  return lines;
}

function fyLabel(iso: string): string {
  const [year, month] = iso.split("-").map(Number);
  if (!year || !month) return "YTD FY";
  const end = month >= 7 ? year + 1 : year;
  return `YTD FY${String(end).slice(-2)}`;
}

function titleDate(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  if (!year || !month || !day) return iso || "Latest session";
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

type RawPeriod = {
  key: string;
  from: string;
  to: string;
  clients: Record<string, unknown> | null;
  matrix: unknown;
};

function readPeriods(html: string): RawPeriod[] {
  const texts = [html];
  for (const match of html.matchAll(/self\.__next_f\.push\((\[[\s\S]*?\])\)<\/script>/g)) {
    try {
      const parsed: unknown = JSON.parse(match[1] ?? "");
      if (Array.isArray(parsed) && typeof parsed[1] === "string") texts.push(parsed[1]);
    } catch {
      /* the next flight chunk is not the periods payload */
    }
  }
  let raw: unknown = null;
  for (const text of texts) {
    const at = text.indexOf('"periods":[');
    if (at < 0) continue;
    const slice = sliceJsonArray(text, text.indexOf("[", at));
    if (!slice) continue;
    try {
      raw = JSON.parse(slice);
      break;
    } catch {
      raw = null;
    }
  }
  if (!Array.isArray(raw)) return [];
  const periods: RawPeriod[] = [];
  for (const item of raw) {
    const row = asRecord(item);
    if (!row || typeof row.key !== "string") continue;
    periods.push({
      key: row.key,
      from: typeof row.from === "string" ? row.from : "",
      to: typeof row.to === "string" ? row.to : "",
      clients: asRecord(row.clients),
      matrix: row.matrix,
    });
  }
  return periods;
}

export function flowCells(usd: number[]): number[] {
  const foreign = (usd[0] ?? 0) + (usd[1] ?? 0) + (usd[2] ?? 0);
  return [usd[0] ?? 0, usd[1] ?? 0, usd[2] ?? 0, foreign, ...usd.slice(3)];
}

export function formatFlowMn(n: number): string {
  const value = n / 1e6;
  if (!Number.isFinite(value) || Math.abs(value) < 0.005) return "0.00";
  const body = Math.abs(value).toFixed(2);
  return value < 0 ? `(${body})` : body;
}

export function parseFipiPage(html: string): FipiBook {
  const periods = readPeriods(html);
  const byKey = new Map(periods.map((period) => [period.key, period]));
  const day = byKey.get("day") ?? periods[0];
  if (!day) throw new Error("FIPI figures were not on the page.");
  const asOf = day.to || day.from;
  const sectors = sectorLines(day.matrix);
  const cumulative: FlowLine[] = [];
  for (const spec of [
    { key: "week", label: "WTD" },
    { key: "month", label: "MTD" },
    { key: "fiscalYear", label: fyLabel(asOf) },
  ]) {
    const period = byKey.get(spec.key);
    if (!period) continue;
    cumulative.push({ label: spec.label, usd: clientUsd(period.clients) });
  }
  return {
    asOf,
    titleDate: titleDate(asOf),
    net: clientUsd(day.clients),
    sectors,
    cumulative,
    source: "NCCPL",
  };
}
