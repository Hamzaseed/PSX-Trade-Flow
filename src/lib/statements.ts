/** Annual figures parsed from a public statement page. Missing cells stay null. Nothing here is estimated. */

export type FiscalYear = {
  year: number;
  revenue: number | null;
  ebit: number | null;
  interestExpense: number | null;
  pretax: number | null;
  tax: number | null;
  netIncome: number | null;
  ebitda: number | null;
  depreciationIs: number | null;
  cash: number | null;
  shortTermInvestments: number | null;
  ppe: number | null;
  goodwill: number | null;
  totalAssets: number | null;
  stDebt: number | null;
  currentPortionDebt: number | null;
  ltDebt: number | null;
  equity: number | null;
  minority: number | null;
  da: number | null;
  wcCash: number | null;
  cfo: number | null;
  capex: number | null;
  businessPurchase: number | null;
  shares: number | null;
  totalDebtReported: number | null;
  effectiveInterest: number | null;
  marketCapPage: number | null;
  siteFcf: number | null;
  pe: number | null;
  pb: number | null;
  evToEbitda: number | null;
  dividendYield: number | null;
};

export type StatementPack = {
  symbol: string;
  name: string;
  industry: string;
  years: FiscalYear[];
};

export type RateSnapshot = {
  policy: number | null;
  policyAsOf: string;
  yield10y: number | null;
  yieldAsOf: string;
};

export function parseMoney(raw: string): number | null {
  const s = raw.replace(/,/g, "").replace(/[−–]/g, "-").replace(/\s/g, "").trim();
  if (!s || s === "-" || s === "—") return null;
  const match = /^(-?)(\d+(?:\.\d+)?)([BMK])?$/i.exec(s);
  if (!match) return null;
  const sign = match[1] ? -1 : 1;
  const n = Number(match[2]);
  if (!Number.isFinite(n)) return null;
  const unit = (match[3] || "").toUpperCase();
  const mult = unit === "B" ? 1e9 : unit === "M" ? 1e6 : unit === "K" ? 1e3 : 1;
  return sign * n * mult;
}

function decodeCell(raw: string): string {
  let text = raw.replace(/<[^>]+>/g, " ");
  const amp = `${String.fromCharCode(38)}amp;`;
  const num = `${String.fromCharCode(38)}#38;`;
  const apos = `${String.fromCharCode(38)}apos;`;
  const nbsp = `${String.fromCharCode(38)}nbsp;`;
  const quote = `${String.fromCharCode(38)}quot;`;
  const num39 = `${String.fromCharCode(38)}#39;`;
  for (let i = 0; i < 3; i++) {
    const next = text.split(amp).join("&").split(num).join("&").split(apos).join("'").split(nbsp).join(" ").split(quote).join('"').split(num39).join("'");
    if (next === text) break;
    text = next;
  }
  return text.replace(/\s+/g, " ").trim();
}

function cellsOf(row: string): string[] {
  const out: string[] = [];
  const re = /<t([dh])\b[^>]*>([\s\S]*?)<\/t\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(row))) out.push(decodeCell(match[2]));
  return out;
}

function norm(label: string): string {
  return label
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function parseCell(raw: string): number | null {
  const s = raw.replace(/,/g, "").replace(/[−–]/g, "-").trim();
  if (!s || s === "-" || s === "—") return null;
  if (/%$/.test(s)) {
    const n = Number(s.slice(0, -1));
    return Number.isFinite(n) ? n / 100 : null;
  }
  if (/x$/i.test(s)) return null;
  return parseMoney(s);
}

type Kind = "income" | "balance" | "cash" | "ratios";

function tableKind(labels: Set<string>): Kind | null {
  if (labels.has("cash from operations") || labels.has("capital expenditures")) return "cash";
  if (labels.has("total assets") || labels.has("long term debt")) return "balance";
  if (labels.has("operating income ebit") || labels.has("total revenue")) return "income";
  if (labels.has("total shares outstanding") || labels.has("effective interest rate") || labels.has("p e ratio") || labels.has("dividend yield")) return "ratios";
  return null;
}

function blankYear(year: number): FiscalYear {
  return {
    year,
    revenue: null,
    ebit: null,
    interestExpense: null,
    pretax: null,
    tax: null,
    netIncome: null,
    ebitda: null,
    depreciationIs: null,
    cash: null,
    shortTermInvestments: null,
    ppe: null,
    goodwill: null,
    totalAssets: null,
    stDebt: null,
    currentPortionDebt: null,
    ltDebt: null,
    equity: null,
    minority: null,
    da: null,
    wcCash: null,
    cfo: null,
    capex: null,
    businessPurchase: null,
    shares: null,
    totalDebtReported: null,
    effectiveInterest: null,
    marketCapPage: null,
    siteFcf: null,
    pe: null,
    pb: null,
    evToEbitda: null,
    dividendYield: null,
  };
}

const FIELD: Record<string, { kind: Kind; key: keyof FiscalYear; abs?: boolean }> = {
  "income:total revenue": { kind: "income", key: "revenue" },
  "income:operating income ebit": { kind: "income", key: "ebit" },
  "income:interest expense": { kind: "income", key: "interestExpense", abs: true },
  "income:pre tax income": { kind: "income", key: "pretax" },
  "income:income tax": { kind: "income", key: "tax", abs: true },
  "income:net income": { kind: "income", key: "netIncome" },
  "income:ebitda": { kind: "income", key: "ebitda" },
  "income:depreciation": { kind: "income", key: "depreciationIs", abs: true },
  "balance:cash and equivalents": { kind: "balance", key: "cash" },
  "balance:short term investments": { kind: "balance", key: "shortTermInvestments" },
  "balance:pp and e net": { kind: "balance", key: "ppe" },
  "balance:goodwill": { kind: "balance", key: "goodwill" },
  "balance:total assets": { kind: "balance", key: "totalAssets" },
  "balance:short term debt": { kind: "balance", key: "stDebt" },
  "balance:current portion of lt debt": { kind: "balance", key: "currentPortionDebt" },
  "balance:long term debt": { kind: "balance", key: "ltDebt" },
  "balance:total equity": { kind: "balance", key: "equity" },
  "balance:minority interest": { kind: "balance", key: "minority" },
  "cash:depreciation and amortization": { kind: "cash", key: "da", abs: true },
  "cash:changes in working capital": { kind: "cash", key: "wcCash" },
  "cash:cash from operations": { kind: "cash", key: "cfo" },
  "cash:capital expenditures": { kind: "cash", key: "capex", abs: true },
  "cash:purchase sale of business": { kind: "cash", key: "businessPurchase" },
  "cash:free cash flow": { kind: "cash", key: "siteFcf" },
  "ratios:total shares outstanding": { kind: "ratios", key: "shares" },
  "ratios:total debt": { kind: "ratios", key: "totalDebtReported", abs: true },
  "ratios:effective interest rate": { kind: "ratios", key: "effectiveInterest" },
  "ratios:market cap": { kind: "ratios", key: "marketCapPage" },
  "ratios:p e ratio": { kind: "ratios", key: "pe" },
  "ratios:p b ratio": { kind: "ratios", key: "pb" },
  "ratios:ev ebitda": { kind: "ratios", key: "evToEbitda" },
  "ratios:dividend yield": { kind: "ratios", key: "dividendYield" },
};

export function parseCompanyMeta(html: string): { name: string; industry: string } {
  const blocks = html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi);
  for (const block of blocks) {
    if (!block[1].includes("Corporation")) continue;
    try {
      const json = JSON.parse(block[1]) as { "@type"?: string; name?: string; industry?: string };
      if (json["@type"] === "Corporation") {
        return { name: String(json.name || "").trim(), industry: String(json.industry || "").trim() };
      }
    } catch {
      /* the next block may still be valid */
    }
  }
  const desc = html.match(/Financial statements for [A-Z0-9.-]+ \(([^)]+)\)/);
  return { name: desc?.[1]?.trim() ?? "", industry: "" };
}

export function parseStatements(symbol: string, html: string): { pack: StatementPack } | { error: string } {
  if (!html || /just a moment|cf-browser-verification|attention required/i.test(html.slice(0, 2500))) {
    return { error: "The statement page could not be read. Try again in a minute." };
  }
  const meta = parseCompanyMeta(html);
  const tables = html.match(/<table[\s\S]*?<\/table>/gi) ?? [];
  const byYear = new Map<number, FiscalYear>();
  const seen = new Set<string>();

  for (const table of tables) {
    const rows = table.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];
    let yearIndex: { year: number; index: number }[] = [];
    const parsed: { label: string; values: { year: number; value: number }[] }[] = [];
    for (const row of rows) {
      const cells = cellsOf(row);
      const years = cells.flatMap((cell, index) => {
        const match = /^FY(\d{4})$/.exec(cell);
        return match ? [{ year: Number(match[1]), index }] : [];
      });
      if (years.length > 0) {
        yearIndex = years;
        continue;
      }
      if (yearIndex.length === 0) continue;
      const label = cells[0] ?? "";
      if (!label) continue;
      const values = yearIndex.flatMap(({ year, index }) => {
        const value = parseCell(cells[index] ?? "");
        return value == null ? [] : [{ year, value }];
      });
      if (values.length === 0) continue;
      parsed.push({ label, values });
    }
    const labels = new Set(parsed.map((row) => norm(row.label)));
    const kind = tableKind(labels);
    if (!kind) continue;
    for (const row of parsed) {
      const key = `${kind}:${norm(row.label)}`;
      const field = FIELD[key];
      if (!field) continue;
      for (const cell of row.values) {
        const stamp = `${key}:${cell.year}`;
        if (seen.has(stamp)) continue;
        seen.add(stamp);
        const year = byYear.get(cell.year) ?? blankYear(cell.year);
        const value = field.abs ? Math.abs(cell.value) : cell.value;
        year[field.key] = value as never;
        byYear.set(cell.year, year);
      }
    }
  }

  const years = [...byYear.values()].sort((a, b) => b.year - a.year).slice(0, 6);
  if (years.length === 0 || years.every((year) => year.revenue == null && year.ebit == null)) {
    return { error: "No annual income statement was found for this symbol." };
  }
  return {
    pack: {
      symbol,
      name: meta.name || symbol,
      industry: meta.industry,
      years,
    },
  };
}

export function parseRates(html: string): RateSnapshot {
  const one = (label: string) => {
    const re = new RegExp(`>${label}</div>\\s*<div[^>]*>([\\d.]+)%</div>([\\s\\S]{0,1200})`, "i");
    const match = re.exec(html);
    if (!match) return { value: null as number | null, asOf: "" };
    const value = Number(match[1]) / 100;
    const dated = match[2].match(/>(\d{1,2} [A-Za-z]{3} \d{4})</) ?? match[2].match(/>(Since [^<]{0,40})</);
    return { value: Number.isFinite(value) ? value : null, asOf: dated?.[1]?.replace(/\s+/g, " ").trim() ?? "" };
  };
  const policy = one("Policy rate");
  const yield10y = one("10Y yield");
  return {
    policy: policy.value,
    policyAsOf: policy.asOf,
    yield10y: yield10y.value,
    yieldAsOf: yield10y.asOf,
  };
}
