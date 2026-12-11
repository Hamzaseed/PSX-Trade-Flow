export type Metric = { label: string; value: string; period: string };
export type MetricGroup = { title: string; items: Metric[] };
export type FinRow = { label: string; cells: string[] };
export type FinTable = { title: string; headers: string[]; rows: FinRow[] };
export type Pair = { label: string; value: string };

export type FundamentalBoard = {
  symbol: string;
  name: string;
  sector: string;
  profile: Pair[];
  groups: MetricGroup[];
  financials: FinTable[];
  ratios: FinTable | null;
  equity: Pair[];
  annualEps: Pair[];
  notes: string[];
};

const INVESTIFY_GROUPS: { title: string; labels: string[] }[] = [
  {
    title: "Earnings and valuation",
    labels: ["Annual EPS", "Latest Quarter EPS", "Year-to-date EPS", "Expected EPS", "Annual P/E", "Expected P/E", "Expected Growth", "PEG Ratio", "Forward PEG", "Book Value / Share", "Market Cap"],
  },
  { title: "Profitability", labels: ["Return on Equity", "Return on Assets", "Return on Capital", "Gross Margin", "Operating Margin", "Net Margin", "EBITDA Margin"] },
  { title: "Financial health", labels: ["Current Ratio", "Quick Ratio", "Debt / Equity"] },
  { title: "Payout", labels: ["Annual Dividend", "Latest Quarter Dividend", "Latest Interim Dividend", "Dividend Yield", "Dividend Cover", "Payout Ratio"] },
];

function textLines(html: string): string[] {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&/g, "&")
    .replace(/&#x27;|'/g, "'")
    .replace(/&nbsp;/g, " ");
  return text
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function isValue(line: string): boolean {
  return /^(Rs\.?\s*)?-?\(?\d[\d,]*(\.\d+)?\)?\s*(%|x|[TBMK])?$/i.test(line) || /^\d[\d,]*(\.\d+)?\s*:\s*1$/.test(line);
}

function isPeriod(line: string): boolean {
  return /\b(FY|1Q|2Q|3Q|4Q|ANNUAL|BASED|UPTO)\b/i.test(line);
}

export function parseInvestifyFundamentals(html: string): MetricGroup[] {
  const lines = textLines(html);
  const found = new Map<string, Metric>();
  for (let i = 0; i < lines.length; i += 1) {
    const label = lines[i];
    if (found.has(label)) continue;
    if (!INVESTIFY_GROUPS.some((group) => group.labels.includes(label))) continue;
    let value = "";
    let period = "";
    for (let j = i + 1; j < Math.min(i + 10, lines.length); j += 1) {
      if (!value && isValue(lines[j])) value = lines[j];
      else if (value && isPeriod(lines[j])) {
        period = lines[j];
        break;
      }
    }
    if (value) found.set(label, { label, value, period });
  }
  return INVESTIFY_GROUPS.map((group) => ({
    title: group.title,
    items: group.labels.flatMap((label) => {
      const item = found.get(label);
      return item ? [item] : [];
    }),
  })).filter((group) => group.items.length > 0);
}

function cellsOf(row: string): string[] {
  return [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((match) =>
    match[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
  );
}

function tablesFrom(chunk: string): FinTable[] {
  const tables: FinTable[] = [];
  let headers: string[] = [];
  let rows: FinRow[] = [];
  const flush = () => {
    if (headers.length > 0 && rows.length > 0) tables.push({ title: "", headers, rows });
    headers = [];
    rows = [];
  };
  for (const raw of chunk.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const cells = cellsOf(raw);
    if (cells.length < 2) continue;
    if (!cells[0]) {
      flush();
      headers = cells.slice(1);
      continue;
    }
    if (headers.length === 0) continue;
    rows.push({ label: cells[0], cells: cells.slice(1) });
  }
  flush();
  return tables;
}

function sliceId(html: string, id: string, until: string): string {
  const start = html.indexOf(`id="${id}"`);
  if (start < 0) return "";
  const end = html.indexOf(`id="${until}"`, start + id.length);
  return html.slice(start, end > start ? end : start + 12_000);
}

export function parsePsxCompany(html: string): { financials: FinTable[]; ratios: FinTable | null; equity: Pair[] } {
  const fin = tablesFrom(sliceId(html, "financials", "ratios"));
  if (fin[0]) fin[0].title = "Annual";
  if (fin[1]) fin[1].title = "Quarterly";
  const ratioTables = tablesFrom(sliceId(html, "ratios", "payouts"));
  const ratios = ratioTables[0] ? { ...ratioTables[0], title: "PSX ratios" } : null;
  const equityChunk = sliceId(html, "equity", "announcements") || sliceId(html, "equity", "financials");
  const equity: Pair[] = [];
  const labels = [...equityChunk.matchAll(/class="stats_label">([\s\S]*?)<\/div>/gi)];
  const values = [...equityChunk.matchAll(/class="stats_value">([\s\S]*?)<\/div>/gi)];
  for (let i = 0; i < Math.min(labels.length, values.length); i += 1) {
    const label = labels[i][1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    const value = values[i][1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (!label || !value) continue;
    equity.push({ label: label === "Free Float" && value.endsWith("%") ? "Free float %" : label, value });
  }
  return { financials: fin.filter((table) => table.rows.length > 0), ratios, equity };
}

export type KhiInfo = {
  fullname?: string;
  address?: string;
  website?: string;
  representative_name?: string;
  representative_designation?: string;
  listing_year?: string;
  paidupcapital?: string;
  paidupvalue?: string;
};

export function profileFromKhi(info: KhiInfo | null, sector: string): { name: string; sector: string; profile: Pair[] } {
  const name = info?.fullname?.trim() || "";
  const profile: Pair[] = [];
  if (sector) profile.push({ label: "Sector", value: sector });
  if (info?.listing_year) profile.push({ label: "Listed", value: info.listing_year });
  if (info?.paidupvalue) profile.push({ label: "Face value", value: info.paidupvalue });
  if (info?.paidupcapital) profile.push({ label: "Paid-up capital", value: Number(info.paidupcapital).toLocaleString("en-PK") });
  if (info?.representative_name) {
    profile.push({
      label: info.representative_designation || "Chief executive",
      value: info.representative_name,
    });
  }
  if (info?.website) profile.push({ label: "Website", value: info.website });
  if (info?.address) profile.push({ label: "Address", value: info.address });
  return { name, sector, profile };
}

export function annualEps(rows: { eps?: string; term?: string; year?: string }[]): Pair[] {
  return rows
    .filter((row) => row.term === "Yr" && row.year && row.eps)
    .slice(0, 6)
    .map((row) => ({ label: row.year as string, value: row.eps as string }));
}
