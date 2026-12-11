import type { FiscalYear, StatementPack } from "./statements.ts";

export type AssumptionInput = {
  beta: number;
  erp: number;
  terminalG: number;
  /** Year-1 revenue growth. Null keeps the model's own conservative path. */
  growthOverride: number | null;
};

export const DEFAULT_ASSUMPTIONS: AssumptionInput = {
  beta: 1,
  erp: 0.06,
  terminalG: 0.045,
  growthOverride: null,
};

export type MarketInput = {
  price: number | null;
  priceSource: "live" | "page" | "missing";
  policy: number | null;
  policyAsOf: string;
  yield10y: number | null;
  yieldAsOf: string;
};

export type Note = { kind: "data" | "assumption" | "warning"; text: string };

export type DcfColumn = {
  label: string;
  actual: boolean;
  revenue: number | null;
  growth: number | null;
  ebit: number | null;
  ebitMargin: number | null;
  ebitda: number | null;
  da: number | null;
  capex: number | null;
  deltaNwc: number | null;
  fcff: number | null;
  pv: number | null;
};

export type SensitivityCell = { wacc: number; g: number; perShare: number | null };

export type ScenarioCase = {
  name: "Bear" | "Base" | "Bull";
  weight: number;
  perShare: number;
  upside: number | null;
  g1: number;
  ebitMargin: number;
  wacc: number;
  terminalG: number;
};

export type MarginCell = { g1: number; margin: number; perShare: number | null };

export type CompanyMultiples = {
  pe: number | null;
  pb: number | null;
  evToEbitda: number | null;
  dividendYield: number | null;
};

export type DcfReport = {
  symbol: string;
  name: string;
  industry: string;
  blocked: { reason: string; reasonUr: string } | null;
  yearsLabel: string;
  price: number | null;
  priceSource: "live" | "page" | "missing";
  shares: number | null;
  marketCap: number | null;
  pageMarketCap: number | null;
  debt: number | null;
  cash: number | null;
  netDebt: number | null;
  minority: number | null;
  rf: number | null;
  rfAsOf: string;
  policy: number | null;
  policyAsOf: string;
  beta: number;
  erp: number;
  ke: number | null;
  kd: number | null;
  tax: number | null;
  equityWeight: number | null;
  debtWeight: number | null;
  wacc: number | null;
  ebitMargin: number | null;
  daPct: number | null;
  capexPct: number | null;
  nwcPct: number | null;
  g1: number | null;
  terminalG: number;
  columns: DcfColumn[];
  pvExplicit: number | null;
  tv: number | null;
  pvTerminal: number | null;
  ev: number | null;
  equityValue: number | null;
  perShare: number | null;
  upside: number | null;
  terminalShare: number | null;
  marketEv: number | null;
  siteFcf: number | null;
  method: "fcff" | "equity";
  sensitivity: SensitivityCell[][];
  marginGrid: MarginCell[][];
  scenarios: ScenarioCase[];
  weightedPerShare: number | null;
  weightedUpside: number | null;
  reverseNote: string;
  multiples: CompanyMultiples;
  notes: Note[];
  means: string[];
  formulaLines: string[];
  urdu: string;
  mna: boolean;
};

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function bn(n: number | null | undefined, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const sign = n < 0 ? "-" : "";
  return sign + (Math.abs(n) / 1e9).toFixed(digits);
}

export function rs(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const sign = n < 0 ? "-" : "";
  const [whole, frac] = Math.abs(n).toFixed(2).split(".");
  return `${sign}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${frac}`;
}

export function pct(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${(n * 100).toFixed(digits)}%`;
}

export function sharesText(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function fcffOf(ebit: number, tax: number, da: number, capex: number, deltaNwc: number): number {
  return ebit * (1 - tax) + da - capex - deltaNwc;
}

function blockKind(industry: string, name: string): "bank" | "insurance" | "cyclical" | "power" | null {
  const text = `${industry} ${name}`.toLowerCase();
  if (/\binsurance\b|\btakaful\b|\bassurance\b/.test(text)) return "insurance";
  if (/\bbanks?\b|\bbanking\b/.test(text)) return "bank";
  if (/\bcement\b|\bsteel\b|\bautomobile\b|\bautos?\b|\bsugar\b|\btextile\b/.test(text)) return "cyclical";
  if (/\bpower\b|\bipp\b|\butilities\b|\butility\b/.test(text)) return "power";
  return null;
}

function num(n: number | null | undefined): n is number {
  return n != null && Number.isFinite(n);
}

function residualEarnings(year: FiscalYear, taxRate: number): number | null {
  if (!num(year.netIncome) || !num(year.ebit) || year.ebit <= 0) return null;
  const nopat = year.ebit * (1 - taxRate);
  const interestAt = num(year.interestExpense) ? year.interestExpense * (1 - taxRate) : 0;
  return year.netIncome - nopat + interestAt;
}

function equityAt(wacc: number, g: number, fcffs: number[], netDebt: number, minority: number, shares: number): number | null {
  if (!(wacc > g + 0.01) || !(shares > 0)) return null;
  let pv = 0;
  for (let i = 0; i < fcffs.length; i++) pv += fcffs[i] / (1 + wacc) ** (i + 1);
  const tv = (fcffs[fcffs.length - 1] * (1 + g)) / (wacc - g);
  const ev = pv + tv / (1 + wacc) ** fcffs.length;
  return (ev - netDebt - minority) / shares;
}

type Drivers = {
  g1: number;
  terminalG: number;
  ebitMargin: number;
  daPct: number;
  capexPct: number;
  nwcPct: number;
  tax: number;
  wacc: number;
};

function projectCase(startRevenue: number, startYear: number, drivers: Drivers, netDebt: number, minority: number, shares: number) {
  if (!(drivers.wacc > drivers.terminalG + 0.01) || !(shares > 0) || !(startRevenue > 0)) return null;
  let rev = startRevenue;
  const fcffs: number[] = [];
  const forecast: DcfColumn[] = [];
  for (let t = 1; t <= 5; t++) {
    const growth = drivers.g1 + (drivers.terminalG - drivers.g1) * ((t - 1) / 4);
    const prev = rev;
    rev = prev * (1 + growth);
    const ebit = drivers.ebitMargin * rev;
    const da = drivers.daPct * rev;
    const capex = drivers.capexPct * rev;
    const deltaNwc = drivers.nwcPct * (rev - prev);
    const fcff = fcffOf(ebit, drivers.tax, da, capex, deltaNwc);
    fcffs.push(fcff);
    forecast.push({
      label: `FY${startYear + t} E`,
      actual: false,
      revenue: rev,
      growth,
      ebit,
      ebitMargin: drivers.ebitMargin,
      ebitda: ebit + da,
      da,
      capex,
      deltaNwc,
      fcff,
      pv: fcff / (1 + drivers.wacc) ** t,
    });
  }
  const pvExplicit = forecast.reduce((sum, column) => sum + (column.pv ?? 0), 0);
  const tv = (fcffs[4] * (1 + drivers.terminalG)) / (drivers.wacc - drivers.terminalG);
  const pvTerminal = tv / (1 + drivers.wacc) ** 5;
  const ev = pvExplicit + pvTerminal;
  const equityValue = ev - netDebt - minority;
  return {
    fcffs,
    forecast,
    pvExplicit,
    tv,
    pvTerminal,
    ev,
    equityValue,
    perShare: equityValue / shares,
    terminalShare: ev !== 0 ? pvTerminal / ev : null,
  };
}

function base(pack: StatementPack, market: MarketInput, input: AssumptionInput, blocked: DcfReport["blocked"]): DcfReport {
  return {
    symbol: pack.symbol,
    name: pack.name,
    industry: pack.industry,
    blocked,
    yearsLabel: pack.years.map((year) => `FY${year.year}`).join(" and ") || "no years",
    price: market.price,
    priceSource: market.priceSource,
    shares: null,
    marketCap: null,
    pageMarketCap: pack.years[0]?.marketCapPage ?? null,
    debt: null,
    cash: null,
    netDebt: null,
    minority: null,
    rf: market.yield10y,
    rfAsOf: market.yieldAsOf,
    policy: market.policy,
    policyAsOf: market.policyAsOf,
    beta: input.beta,
    erp: input.erp,
    ke: null,
    kd: null,
    tax: null,
    equityWeight: null,
    debtWeight: null,
    wacc: null,
    ebitMargin: null,
    daPct: null,
    capexPct: null,
    nwcPct: null,
    g1: null,
    terminalG: input.terminalG,
    columns: [],
    pvExplicit: null,
    tv: null,
    pvTerminal: null,
    ev: null,
    equityValue: null,
    perShare: null,
    upside: null,
    terminalShare: null,
    marketEv: null,
    siteFcf: pack.years[0]?.siteFcf ?? null,
    method: "fcff",
    sensitivity: [],
    marginGrid: [],
    scenarios: [],
    weightedPerShare: null,
    weightedUpside: null,
    reverseNote: "",
    multiples: { pe: null, pb: null, evToEbitda: null, dividendYield: null },
    notes: [],
    means: [],
    formulaLines: [],
    urdu: blocked?.reasonUr ?? "",
    mna: false,
  };
}

function buildEquityAppraisal(pack: StatementPack, market: MarketInput, input: AssumptionInput, kind: "bank" | "insurance"): DcfReport {
  const latest = pack.years[0];
  const prior = pack.years[1] ?? null;
  const label = kind === "bank" ? "Bank" : "Insurer";
  const fail = (reason: string, reasonUr: string) => {
    const report = base(pack, market, input, { reason, reasonUr });
    report.method = "equity";
    report.means = [reason, "Analysis only, not financial advice."];
    report.urdu = `${reasonUr}\n\nYeh analysis hai, financial advice nahi.`;
    return report;
  };
  if (!latest || !num(latest.equity) || latest.equity <= 0 || !num(latest.netIncome)) {
    return fail(
      `${label} appraisal needs book equity and net earnings. Those lines are not both on the page, so no value is invented.`,
      "Book equity ya net earnings nahi mili, is liye bank ya insurance ki value nahi banayi.",
    );
  }
  if (market.yield10y == null) {
    return fail("The 10-year PIB yield was not available, so the cost of equity is not built.", "10 saal ki PIB yield nahi mili, is liye cost of equity nahi bana.");
  }
  let price = market.price;
  let priceSource = market.priceSource;
  if (!num(price) && num(latest.shares) && latest.shares > 0 && num(latest.marketCapPage) && latest.marketCapPage > 0) {
    price = latest.marketCapPage / latest.shares;
    priceSource = "page";
  }
  if (!num(price) || !num(latest.shares) || latest.shares <= 0) {
    return fail("Price or the share count is missing, so a per-share value is not invented.", "Price ya shares ka number nahi mila, is liye per-share value nahi banayi.");
  }
  const shareCount = latest.shares;
  const book = latest.equity;
  const avgBook = prior && num(prior.equity) && prior.equity > 0 ? (book + prior.equity) / 2 : book;
  const roe = latest.netIncome / avgBook;
  const ke0 = market.yield10y + input.beta * input.erp;
  let growth = Math.min(0.03, input.terminalG);
  let growthText = "A dividend payout was not on the page, so growth is capped at 3%. That is an assumption.";
  const eps = shareCount > 0 ? latest.netIncome / shareCount : null;
  const pagePrice = num(latest.marketCapPage) && shareCount > 0 ? latest.marketCapPage / shareCount : null;
  if (num(latest.dividendYield) && pagePrice != null && eps != null && eps > 0) {
    const payout = (latest.dividendYield * pagePrice) / eps;
    if (payout > 0 && payout < 1.05) {
      const retention = 1 - Math.min(payout, 0.9);
      growth = clamp(retention * Math.max(roe, 0), 0, Math.min(0.045, ke0 - 0.025));
      growthText = `Growth is retention ${pct(retention)} times ROE. Retention comes from the reported dividend, and it is not allowed above 4.5% or within 2.5 points of the cost of equity.`;
    }
  }
  if (!(ke0 > growth + 0.015)) growth = Math.max(0, ke0 - 0.02);
  const perAt = (roeX: number, keX: number, gX: number) => {
    if (!(keX > gX + 0.01) || !(shareCount > 0)) return null;
    const equity = roeX <= gX ? (Math.max(roeX, 0) * book) / keX : (book * (roeX - gX)) / (keX - gX);
    return equity / shareCount;
  };
  const perShare = perAt(roe, ke0, growth);
  if (perShare == null) {
    return fail("Cost of equity is too close to growth, so the residual-income value is not built.", "Cost of equity growth ke itna qareeb hai ke value nahi bani.");
  }
  const equityValue = perShare * shareCount;
  const upside = price > 0 ? perShare / price - 1 : null;
  const bearRoe = Math.max(0.01, roe - 0.02);
  const bullRoe = Math.min(0.35, roe + 0.01);
  const cases: { name: ScenarioCase["name"]; weight: number; roe: number; ke: number; g: number }[] = [
    { name: "Bear", weight: 0.25, roe: bearRoe, ke: ke0 + 0.015, g: Math.max(0, growth - 0.005) },
    { name: "Base", weight: 0.5, roe, ke: ke0, g: growth },
    { name: "Bull", weight: 0.25, roe: bullRoe, ke: Math.max(growth + 0.02, ke0 - 0.01), g: Math.min(0.045, growth + 0.005) },
  ];
  const scenarios = cases.flatMap((item) => {
    const value = perAt(item.roe, item.ke, item.g);
    if (value == null) return [];
    return [{ name: item.name, weight: item.weight, perShare: value, upside: price > 0 ? value / price - 1 : null, g1: item.g, ebitMargin: item.roe, wacc: item.ke, terminalG: item.g }];
  });
  const weightSum = scenarios.reduce((sum, item) => sum + item.weight, 0);
  const weightedPerShare = weightSum > 0 ? scenarios.reduce((sum, item) => sum + item.perShare * item.weight, 0) / weightSum : null;
  const keShocks = [-0.02, -0.01, 0, 0.01, 0.02];
  const gShocks = [-0.01, -0.005, 0, 0.005, 0.01];
  const sensitivity = keShocks.map((keShock) =>
    gShocks.map((gShock) => {
      const cellKe = ke0 + keShock;
      const cellG = Math.max(0, growth + gShock);
      return { wacc: cellKe, g: cellG, perShare: perAt(roe, cellKe, cellG) };
    }),
  );
  const bookPerShare = book / shareCount;
  const justified = bookPerShare > 0 ? perShare / bookPerShare : null;
  const signed = (n: number | null) => (n == null ? "—" : `${n >= 0 ? "+" : ""}${pct(n)}`);
  const notes: Note[] = [
    { kind: "data", text: `${label} report. Deposits, float, and reserves are not treated as debt, and no factory free-cash-flow is built.` },
    { kind: "data", text: `Book equity is ${bn(book)}bn. ROE is latest earnings ${bn(latest.netIncome)}bn divided by ${prior && avgBook !== book ? "average" : "latest"} book ${bn(avgBook)}bn, ${pct(roe)}.` },
    { kind: "assumption", text: `Cost of equity is ${pct(market.yield10y)} + ${input.beta.toFixed(2)} × ${pct(input.erp)} = ${pct(ke0)}. Beta and the equity premium are assumptions.` },
    { kind: "assumption", text: growthText },
  ];
  const means = [
    `Weighted fair value is Rs ${rs(weightedPerShare)} against ${priceSource === "live" ? "a live price" : "a page price"} of Rs ${rs(price)} (${signed(weightedPerShare != null && price > 0 ? weightedPerShare / price - 1 : null)}). Base alone is Rs ${rs(perShare)} (${signed(upside)}).`,
    `This is a ${label.toLowerCase()} residual-income value, not an industrial DCF. Justified price-to-book is ${justified == null ? "—" : justified.toFixed(2)} against book value of Rs ${rs(bookPerShare)}.`,
    `The key bet is that ROE stays near ${pct(roe)} and the cost of equity stays near ${pct(ke0)}. Growth used here is ${pct(growth)}.`,
    "Main risk is the ROE fading or the cost of equity rising. Analysis only, not financial advice.",
  ];
  const formulaLines = [
    "Value = book equity × (ROE − g) / (cost of equity − g)",
    `ROE = ${bn(latest.netIncome)} / ${bn(avgBook)} = ${pct(roe)}`,
    `Cost of equity = ${pct(market.yield10y)} + ${input.beta.toFixed(2)} × ${pct(input.erp)} = ${pct(ke0)}`,
    `Growth = ${pct(growth)}. ${growthText}`,
    `Base value = ${bn(book)} × (${pct(roe)} − ${pct(growth)}) / (${pct(ke0)} − ${pct(growth)}) = ${bn(equityValue)}bn`,
    `Per share = ${bn(equityValue)}bn / ${sharesText(shareCount)} = Rs ${rs(perShare)}`,
    "If ROE does not exceed growth, the formula drops growth and uses earnings / cost of equity. Deposits and float are not debt.",
  ];
  const report = base(pack, market, input, null);
  report.method = "equity";
  report.price = price;
  report.priceSource = priceSource;
  report.shares = shareCount;
  report.marketCap = price * shareCount;
  report.pageMarketCap = latest.marketCapPage;
  report.ev = book;
  report.equityValue = equityValue;
  report.marketEv = price * shareCount;
  report.ke = ke0;
  report.ebitMargin = roe;
  report.g1 = growth;
  report.terminalG = growth;
  report.perShare = perShare;
  report.upside = upside;
  report.sensitivity = sensitivity;
  report.scenarios = scenarios;
  report.weightedPerShare = weightedPerShare;
  report.weightedUpside = weightedPerShare != null && price > 0 ? weightedPerShare / price - 1 : null;
  report.notes = notes;
  report.means = means;
  report.formulaLines = formulaLines;
  report.multiples = { pe: latest.pe, pb: latest.pb, evToEbitda: latest.evToEbitda, dividendYield: latest.dividendYield };
  report.urdu = `Yeh ${kind === "bank" ? "bank" : "insurance"} ka residual-income hisaab hai, factory wala cash flow nahi. Book Rs ${rs(bookPerShare)} hai aur base value Rs ${rs(perShare)} hai. ROE ${pct(roe)} hai, cost of equity ${pct(ke0)} hai. Deposits ya float ko debt nahi mana. Yeh analysis hai, financial advice nahi.`;
  return report;
}

export function buildDcf(pack: StatementPack, market: MarketInput, raw: AssumptionInput): DcfReport {
  const input: AssumptionInput = {
    beta: clamp(raw.beta, 0.2, 2.5),
    erp: clamp(raw.erp, 0.02, 0.12),
    terminalG: clamp(raw.terminalG, 0.02, 0.06),
    growthOverride: raw.growthOverride == null || !Number.isFinite(raw.growthOverride) ? null : clamp(raw.growthOverride, -0.15, 0.15),
  };
  const kind = blockKind(pack.industry, pack.name);
  if (kind === "bank" || kind === "insurance") return buildEquityAppraisal(pack, market, input, kind);

  const latest = pack.years[0];
  const prior = pack.years[1] ?? null;
  if (!latest || !num(latest.revenue) || latest.revenue <= 0 || !num(latest.ebit)) {
    const reason = "The statement page does not have both revenue and operating profit, so no FCFF model is built. Missing lines are not filled in.";
    const report = base(pack, market, input, { reason, reasonUr: "Revenue ya operating profit page par nahi mila, is liye model nahi bana. Khali lines khud se nahi bhari." });
    report.urdu = `${report.blocked?.reasonUr}\n\nYeh analysis hai, financial advice nahi.`;
    report.means = [reason];
    return report;
  }
  if (latest.ebit <= 0) {
    const reason = "Latest operating profit is not positive. A loss year is not turned into a positive forecast here.";
    const report = base(pack, market, input, { reason, reasonUr: "Akhri saal ka operating profit positive nahi. Nuqsan ko yahan forecast mein munafa nahi banaya gaya." });
    report.urdu = `${report.blocked?.reasonUr}\n\nYeh analysis hai, financial advice nahi.`;
    report.means = [reason];
    return report;
  }
  if (market.yield10y == null) {
    const reason = "The 10-year PIB yield was not available, so WACC is not built. No risk-free rate was invented.";
    const report = base(pack, market, input, { reason, reasonUr: "10 saal ki PIB yield nahi mili, is liye WACC nahi bana. Koi rate khud se nahi rakha." });
    report.urdu = `${report.blocked?.reasonUr}\n\nYeh analysis hai, financial advice nahi.`;
    report.means = [reason];
    return report;
  }

  const notes: Note[] = [];
  const yearsLabel = pack.years.map((year) => `FY${year.year}`).join(", ");
  notes.push({
    kind: "data",
    text: `Reported years on the source: ${yearsLabel}. Drivers use the latest two only. Older history is not invented to fill a five-year lookback.`,
  });

  let price = market.price;
  let priceSource = market.priceSource;
  if (!num(price) && num(latest.shares) && latest.shares > 0 && num(latest.marketCapPage) && latest.marketCapPage > 0) {
    price = latest.marketCapPage / latest.shares;
    priceSource = "page";
    notes.push({
      kind: "warning",
      text: "Live price was missing. Price is the statement page's market cap divided by its share count, and that page can be stale.",
    });
  }
  if (!num(price) || !num(latest.shares) || latest.shares <= 0) {
    const reason = !num(latest.shares)
      ? "Share count is not on the statement page, so a per-share value is not invented."
      : "No live price and no page market cap, so equity weight and upside are not invented.";
    const report = base(pack, market, input, { reason, reasonUr: "Price ya share count mukammal nahi, is liye per-share value nahi banayi." });
    report.notes = notes;
    report.means = [reason];
    report.urdu = "Price ya shares ka number mukammal nahi mila, is liye per-share value nahi banayi. Yeh analysis hai, financial advice nahi.";
    return report;
  }
  const shareCount = latest.shares;
  const startRevenue = latest.revenue;

  const debtParts = [latest.stDebt, latest.currentPortionDebt, latest.ltDebt];
  const debtFromLines = debtParts.some((part) => num(part));
  const summed = debtFromLines ? debtParts.reduce<number>((sum, part) => sum + (num(part) ? part : 0), 0) : null;
  const stated = num(latest.totalDebtReported) ? latest.totalDebtReported : null;
  const shortAndLong = (num(latest.stDebt) ? latest.stDebt : 0) + (num(latest.ltDebt) ? latest.ltDebt : 0);
  const currentAlreadyInShort =
    stated != null &&
    summed != null &&
    num(latest.currentPortionDebt) &&
    latest.currentPortionDebt > 0 &&
    summed > stated * 1.03 &&
    Math.abs(shortAndLong - stated) <= 0.05 * Math.max(stated, 1);
  const debt = currentAlreadyInShort ? stated : summed != null ? summed : stated;
  if (!num(debt)) {
    const reason = "Debt lines are missing, so net debt and WACC are not built.";
    const report = base(pack, market, input, { reason, reasonUr: "Debt ki lines nahi milin, is liye WACC nahi bana." });
    report.urdu = "Debt ka number nahi mila, is liye model nahi bana. Khali jagah par debt assume nahi ki. Yeh analysis hai, financial advice nahi.";
    return report;
  }
  if (currentAlreadyInShort) {
    notes.push({
      kind: "data",
      text: `Debt is the page's Total Debt, ${bn(debt)}bn. Short-term debt plus long-term debt already equals that figure, so the current portion (${bn(latest.currentPortionDebt)}bn) is not added again.`,
    });
  } else if (debtFromLines && stated != null && summed != null && Math.abs(summed - stated) > 0.03 * Math.max(summed, 1)) {
    notes.push({
      kind: "data",
      text: `Debt is short-term debt + current portion + long-term debt (${bn(debt)}bn). The page's Total Debt line is ${bn(stated)}bn. This model uses the three balance-sheet lines.`,
    });
  } else if (debtFromLines) {
    notes.push({ kind: "data", text: `Debt is short-term debt + current portion of long-term debt + long-term debt = ${bn(debt)}bn.` });
  } else {
    notes.push({ kind: "warning", text: `The three debt lines were missing. Debt is the page's Total Debt figure, ${bn(debt)}bn.` });
  }

  const cash = (num(latest.cash) ? latest.cash : 0) + (num(latest.shortTermInvestments) ? latest.shortTermInvestments : 0);
  notes.push({
    kind: "data",
    text: `Cash taken off is cash and short-term investments, ${bn(cash)}bn, not cash in the bank alone.`,
  });
  const netDebt = debt - cash;
  const minority = num(latest.minority) && latest.minority > 0 ? latest.minority : 0;
  if (minority > 0) {
    notes.push({
      kind: "warning",
      text: `Book minority interest of ${bn(minority)}bn is taken off equity value so ordinary shareholders are not given the whole firm. Book value is not market value. That is a choice, flagged rather than hidden.`,
    });
  }

  const mna =
    (prior != null &&
      num(latest.goodwill) &&
      num(prior.goodwill) &&
      latest.goodwill - prior.goodwill > 0.05 * (num(latest.totalAssets) ? latest.totalAssets : latest.revenue)) ||
    (prior != null && num(latest.ppe) && num(prior.ppe) && prior.ppe > 0 && latest.ppe / prior.ppe - 1 > 0.4) ||
    (num(latest.businessPurchase) && Math.abs(latest.businessPurchase) > 0.1 * latest.revenue);

  const reportedTax =
    num(latest.pretax) && latest.pretax > 0 && num(latest.tax) ? latest.tax / latest.pretax : null;
  const tax = reportedTax != null && reportedTax >= 0 && reportedTax <= 0.45 ? reportedTax : 0.29;
  notes.push(
    reportedTax != null && tax === reportedTax
      ? { kind: "data", text: `Tax rate is the latest year's tax divided by pre-tax profit, ${pct(tax)}. It is held flat. Holding it flat is an assumption.` }
      : { kind: "assumption", text: "A clean effective tax rate was not on the page (missing or outside 0–45%). Forecast tax is set at 29%. That is an assumption, close to the usual corporate rate, not a reported figure." },
  );

  let kd = num(latest.effectiveInterest) && latest.effectiveInterest > 0 && latest.effectiveInterest < 0.4 ? latest.effectiveInterest : null;
  if (kd != null) {
    notes.push({ kind: "data", text: `Pre-tax cost of debt is the page's effective interest rate, ${pct(kd)}.` });
  } else if (num(latest.interestExpense) && debt > 0) {
    kd = latest.interestExpense / debt;
    notes.push({
      kind: "assumption",
      text: `No effective interest rate on the page. Pre-tax cost of debt is latest interest expense divided by the debt used here, ${pct(kd)}.`,
    });
  } else {
    kd = market.yield10y;
    notes.push({
      kind: "assumption",
      text: `Cost of debt was not on the page. The 10-year PIB yield, ${pct(kd)}, is used as the pre-tax cost of debt. That is an assumption.`,
    });
  }

  const ke = market.yield10y + input.beta * input.erp;
  const sector = blockKind(pack.industry, pack.name);
  const marketCap = price * latest.shares;
  const capital = marketCap + debt;
  const equityWeight = marketCap / capital;
  const debtWeight = debt / capital;
  let wacc = ke * equityWeight + kd * (1 - tax) * debtWeight;
  let terminalG = input.terminalG;
  if (sector === "power" && terminalG > 0.03) {
    terminalG = 0.03;
    notes.push({
      kind: "assumption",
      text: "Power and utility contracts do not get a 4–5% forever growth rate. Terminal growth is capped at 3%.",
    });
  } else if (sector == null) {
    notes.push({
      kind: "data",
      text: "This sector is valued on operating free cash flow. Banks, insurers, and contracted power companies take a different report.",
    });
  }
  if (terminalG > wacc - 0.02) {
    terminalG = Math.max(0.02, wacc - 0.02);
    notes.push({
      kind: "warning",
      text: `Terminal growth was cut to ${pct(terminalG)} so it stays at least 2 points under WACC. A growth rate next to WACC makes the terminal value explode.`,
    });
  }
  notes.push({
    kind: "assumption",
    text: `Beta ${input.beta.toFixed(2)} is not on the statement page. Equity premium ${pct(input.erp)} is only the extra return over the PKR 10-year PIB yield (${pct(market.yield10y)}, ${market.yieldAsOf || "date not shown"}), because that yield already contains Pakistan risk. Both are assumptions. Cost of equity is ${pct(ke)}.`,
  });
  notes.push({
    kind: "data",
    text: `WACC weights today's market cap (${bn(marketCap)}bn, ${priceSource === "live" ? "live price × shares" : "page price × shares"}) against book debt. Equity weight ${pct(equityWeight)}, debt weight ${pct(debtWeight)}. WACC ${pct(wacc)}.`,
  });
  if (num(latest.marketCapPage) && Math.abs(latest.marketCapPage - marketCap) / marketCap > 0.03) {
    notes.push({
      kind: "warning",
      text: `The statement page market cap is ${bn(latest.marketCapPage)}bn. This report uses ${bn(marketCap)}bn from ${priceSource === "live" ? "the live price" : "the page price"} times the latest share count.`,
    });
  }
  if (prior && num(prior.shares) && Math.abs(prior.shares - latest.shares) / latest.shares > 0.01) {
    notes.push({
      kind: "warning",
      text: `Share count moved from ${sharesText(prior.shares)} to ${sharesText(latest.shares)}. Per-share value uses the latest count only. Further issuance is not forecast.`,
    });
  }

  const latestMargin = latest.ebit / latest.revenue;
  const priorMargin =
    prior && num(prior.ebit) && num(prior.revenue) && prior.revenue > 0 && prior.ebit > 0 ? prior.ebit / prior.revenue : null;
  let ebitMargin = latestMargin;
  if (sector === "cyclical" && priorMargin != null) {
    ebitMargin = (latestMargin + priorMargin) / 2;
    notes.push({
      kind: "assumption",
      text: `This cyclical sector is valued on operating cash flow, with the margin averaged across the two reported years at ${pct(ebitMargin)}. The latest year alone was ${pct(latestMargin)}. Cement, steel, autos, sugar, and textiles swing with the cycle, so one year is not the base.`,
    });
  } else {
    notes.push({
      kind: "assumption",
      text:
        priorMargin != null && Math.abs(priorMargin - latestMargin) > 0.005
          ? `Base operating margin is the latest reported year, ${pct(ebitMargin)}, held flat. The earlier year was ${pct(priorMargin)}. Using the latest year, not a blend, is a choice.`
          : `Base operating margin is the latest reported year, ${pct(ebitMargin)}, held flat.`,
    });
  }

  const daBase = num(latest.da) ? latest.da : num(latest.depreciationIs) ? latest.depreciationIs : 0;
  const daPct = daBase / latest.revenue;
  if (!num(latest.da) && !num(latest.depreciationIs)) {
    notes.push({ kind: "assumption", text: "Depreciation was not on the page, so the cash-flow add-back is set at 0. That can understate FCFF." });
  } else {
    notes.push({
      kind: "assumption",
      text: `D&A stays at ${pct(daPct)} of sales, from ${num(latest.da) ? "cash-flow depreciation and amortization" : "income-statement depreciation"} in the latest year.`,
    });
  }

  const capexRatios = [latest, prior]
    .filter((year): year is FiscalYear => year != null && num(year.capex) && num(year.revenue) && year.revenue > 0)
    .map((year) => year.capex! / year.revenue!);
  const capexPct = capexRatios.length > 0 ? Math.max(...capexRatios) : daPct;
  notes.push({
    kind: "assumption",
    text:
      capexRatios.length > 0
        ? `Capex stays at ${pct(capexPct)} of sales, the higher of the reported capex-to-sales ratios.`
        : `Capex was missing, so it is set equal to D&A (${pct(capexPct)} of sales). That is an assumption.`,
  });

  let nwcPct = 0.08;
  let nwcNote = "Working-capital history was incomplete, so future growth is assumed to absorb 8% of each revenue increase. Working capital is not set to zero.";
  if (!mna && prior && num(prior.revenue) && num(latest.wcCash) && latest.revenue !== prior.revenue) {
    const hist = -latest.wcCash / (latest.revenue - prior.revenue);
    if (hist > 0) {
      nwcPct = clamp(hist, 0.02, 0.25);
      nwcNote = `Working capital uses ${pct(nwcPct)} of each revenue increase, from the latest cash-flow movement. It is kept between 2% and 25%, and it is not set to zero.`;
    } else {
      nwcPct = clamp(Math.abs(hist), 0.02, 0.2);
      nwcNote = `The latest year released cash from working capital. That release is not forecast again. Future growth is assumed to absorb ${pct(nwcPct)} of each revenue increase, the size of that movement with the sign flipped, and not below 2%. The sign flip is an assumption.`;
    }
  } else if (mna) {
    nwcNote = "Because the latest year looks like a deal, the reported working-capital cash effect is ignored. Future growth is assumed to absorb 8% of the revenue increase. Working capital is not set to zero.";
  }
  notes.push({ kind: "assumption", text: nwcNote });

  const yoy = prior && num(prior.revenue) && prior.revenue > 0 ? latest.revenue / prior.revenue - 1 : null;
  let g1: number;
  if (input.growthOverride != null) {
    g1 = input.growthOverride;
    notes.push({ kind: "assumption", text: `Year-1 growth is the ${pct(g1)} you set, not a figure from the statements. It fades in a straight line to terminal growth.` });
  } else if (mna) {
    g1 = 0.06;
    notes.push({
      kind: "warning",
      text: "Goodwill, plant, or a business purchase jumped. The latest revenue change is not treated as organic, and the page does not say whether the deal was a full year or a stub. Year-1 growth is set at 6% and fades to the terminal rate. No partial year is annualized, because the months are not on the page.",
    });
  } else if (yoy == null) {
    g1 = 0.05;
    notes.push({ kind: "assumption", text: "Only one revenue year is on the page, so year-1 growth is set at 5% and fades to the terminal rate." });
  } else if (yoy > 0.15) {
    g1 = 0.1;
    notes.push({ kind: "assumption", text: `Reported revenue growth was ${pct(yoy)}. Year-1 growth is capped at 10%, then fades. The cap is an assumption.` });
  } else if (yoy < 0) {
    g1 = Math.max(yoy, -0.08);
    notes.push({ kind: "assumption", text: `Year-1 growth starts at the reported decline of ${pct(yoy)}, and not below -8%, then fades toward the terminal rate.` });
  } else {
    g1 = yoy;
    notes.push({ kind: "data", text: `Year-1 growth starts at the reported revenue change of ${pct(yoy)}, then fades in a straight line to terminal growth. The fade is an assumption.` });
  }
  notes.push({
    kind: "assumption",
    text: `Terminal growth is ${pct(terminalG)}. The preferred band is 4% to 5%. It is an assumption, not a forecast from the company.`,
  });

  let equityStake = 0;
  const latestOther = residualEarnings(latest, tax);
  const priorOther = prior ? residualEarnings(prior, tax) : null;
  const nopat = latest.ebit * (1 - tax);
  if (
    latestOther != null &&
    priorOther != null &&
    latestOther > nopat * 0.25 &&
    priorOther > 0 &&
    ke > terminalG + 0.01
  ) {
    const recurring = Math.min(latestOther, priorOther);
    const stakeGrowth = Math.min(0.02, terminalG);
    equityStake = (recurring * (1 + stakeGrowth)) / (ke - stakeGrowth);
    notes.push({
      kind: "warning",
      text: `Net income is well above after-tax operating profit in both years (${bn(latestOther)}bn and ${bn(priorOther)}bn). For a holding company that is the associate and joint-venture profit missing from EBIT. The lower year, ${bn(recurring)}bn, is capitalized at the cost of equity with growth capped at ${pct(stakeGrowth)}, not at the full terminal rate, and added to equity value. Operating FCFF is unchanged. A portal EPS that is only the parent company is not used here.`,
    });
  }

  const histDa = num(latest.da) ? latest.da : num(latest.depreciationIs) ? latest.depreciationIs : null;
  const histDelta = num(latest.wcCash) ? -latest.wcCash : null;
  const histFcff =
    num(histDa) && num(latest.capex) && num(histDelta) && reportedTax != null && reportedTax >= 0 && reportedTax <= 0.45
      ? fcffOf(latest.ebit, reportedTax, histDa, latest.capex, histDelta)
      : null;
  if (histFcff != null && num(latest.siteFcf)) {
    notes.push({
      kind: "data",
      text: `The page highlights Free Cash Flow of ${bn(latest.siteFcf)}bn, which is cash from operations minus capex. FCFF here is EBIT after tax plus D&A minus capex minus the increase in working capital: ${bn(histFcff)}bn. They are not the same line.`,
    });
  }

  const columns: DcfColumn[] = [];
  const actualEbitda = num(latest.ebitda) ? latest.ebitda : num(histDa) ? latest.ebit + histDa : null;
  columns.push({
    label: `FY${latest.year} A`,
    actual: true,
    revenue: latest.revenue,
    growth: yoy,
    ebit: latest.ebit,
    ebitMargin: latest.ebit / latest.revenue,
    ebitda: actualEbitda,
    da: histDa,
    capex: num(latest.capex) ? latest.capex : null,
    deltaNwc: histDelta,
    fcff: histFcff,
    pv: null,
  });

  const baseDrivers: Drivers = { g1, terminalG, ebitMargin, daPct, capexPct, nwcPct, tax, wacc };
  const projected = projectCase(startRevenue, latest.year, baseDrivers, netDebt, minority, shareCount);
  if (!projected) {
    const reason = "WACC is too close to terminal growth, so the terminal value is not built.";
    const report = base(pack, market, input, { reason, reasonUr: "WACC terminal growth ke itna qareeb hai ke terminal value nahi bani." });
    report.notes = notes;
    report.means = [reason];
    report.urdu = "WACC terminal growth ke itna qareeb hai ke terminal value nahi bani. Yeh analysis hai, financial advice nahi.";
    return report;
  }
  columns.push(...projected.forecast);
  const { fcffs, pvExplicit, tv, pvTerminal } = projected;
  const ev = projected.ev + equityStake;
  const equityValue = projected.equityValue + equityStake;
  const perShare = equityValue / shareCount;
  const upside = price > 0 ? perShare / price - 1 : null;
  const terminalShare = projected.ev !== 0 ? projected.pvTerminal / projected.ev : null;
  const marketEv = marketCap + netDebt;

  const bearG = g1 > 0 ? Math.max(0.01, g1 * 0.5) : Math.max(-0.08, g1 - 0.02);
  const bullG = Math.min(mna ? 0.09 : 0.12, g1 + 0.03);
  const lowerMargin = priorMargin != null ? Math.min(latestMargin, priorMargin) : latestMargin - 0.015;
  const bearMargin = Math.max(0.02, lowerMargin < latestMargin - 0.001 ? lowerMargin : latestMargin - 0.015);
  const higherMargin = priorMargin != null ? Math.max(latestMargin, priorMargin) : latestMargin;
  const bullMargin = Math.min(0.45, higherMargin > latestMargin + 0.001 ? higherMargin : latestMargin + 0.01);
  const bullCapex = Math.max(daPct, capexRatios.length > 1 ? Math.min(...capexRatios) : capexPct - 0.005);
  const bearWacc = wacc + 0.015;
  const bearTerm = Math.min(Math.max(0.035, terminalG - 0.005), bearWacc - 0.015);
  let bullWacc = wacc - 0.01;
  const bullTerm = Math.min(0.055, terminalG + 0.005);
  if (bullWacc <= bullTerm + 0.015) bullWacc = bullTerm + 0.015;
  if (bullWacc >= wacc) bullWacc = Math.max(bullTerm + 0.015, wacc - 0.005);

  const caseRun = (name: ScenarioCase["name"], weight: number, drivers: Drivers): ScenarioCase | null => {
    const run = name === "Base" ? projected : projectCase(startRevenue, latest.year, drivers, netDebt, minority, shareCount);
    if (!run) return null;
    const casePerShare = run.perShare + equityStake / shareCount;
    return {
      name,
      weight,
      perShare: casePerShare,
      upside: price > 0 ? casePerShare / price - 1 : null,
      g1: drivers.g1,
      ebitMargin: drivers.ebitMargin,
      wacc: drivers.wacc,
      terminalG: drivers.terminalG,
    };
  };
  const scenarios = [
    caseRun("Bear", 0.25, { ...baseDrivers, g1: bearG, terminalG: bearTerm, ebitMargin: bearMargin, capexPct: capexPct + 0.01, wacc: bearWacc }),
    caseRun("Base", 0.5, baseDrivers),
    caseRun("Bull", 0.25, { ...baseDrivers, g1: bullG, terminalG: bullTerm, ebitMargin: bullMargin, capexPct: bullCapex, wacc: bullWacc }),
  ].filter((item): item is ScenarioCase => item != null);
  const weightSum = scenarios.reduce((sum, item) => sum + item.weight, 0);
  const weightedPerShare = weightSum > 0 ? scenarios.reduce((sum, item) => sum + item.perShare * item.weight, 0) / weightSum : null;
  const weightedUpside = weightedPerShare != null && price > 0 ? weightedPerShare / price - 1 : null;
  notes.push({
    kind: "assumption",
    text: `Bear, base and bull are weighted 25% / 50% / 25%. Bear is slower growth, the lower margin, one extra point of capex, and WACC plus 1.5 points. Bull is a modest recovery and WACC minus 1 point, not taken under 1.5 points above its terminal growth. Weighted value is Rs ${rs(weightedPerShare)}.`,
  });

  const valueAt = (drivers: Drivers) => {
    const operating = projectCase(startRevenue, latest.year, drivers, netDebt, minority, shareCount)?.perShare ?? null;
    return operating == null ? null : operating + equityStake / shareCount;
  };
  const implied = (lo: number, hi: number, apply: (x: number) => Drivers) => {
    const lowV = valueAt(apply(lo));
    const highV = valueAt(apply(hi));
    if (lowV == null || highV == null) return null as number | "below" | "above" | null;
    const rising = highV >= lowV;
    const minV = Math.min(lowV, highV);
    const maxV = Math.max(lowV, highV);
    if (price < minV - 0.01) return "below" as const;
    if (price > maxV + 0.01) return "above" as const;
    let a = lo;
    let b = hi;
    for (let i = 0; i < 36; i++) {
      const mid = (a + b) / 2;
      const v = valueAt(apply(mid));
      if (v == null) return null;
      if ((rising && v < price) || (!rising && v > price)) a = mid;
      else b = mid;
    }
    return (a + b) / 2;
  };
  const say = (label: string, found: number | "below" | "above" | null, lo: string, hi: string) => {
    if (typeof found === "number") return `${label} of about ${pct(found)}`;
    if (found === "above") return `${label} above the searched band (${lo} to ${hi})`;
    if (found === "below") return `${label} below the searched band (${lo} to ${hi})`;
    return `${label} that could not be solved`;
  };
  const growthHit = implied(-0.15, 0.25, (g) => ({ ...baseDrivers, g1: g }));
  const marginHit = implied(0.02, 0.45, (m) => ({ ...baseDrivers, ebitMargin: m }));
  const reverseNote = `Holding the other base inputs fixed, the live price implies ${say("year-1 growth", growthHit, "−15%", "25%")}, or ${say("an operating margin", marginHit, "2%", "45%")}.`;

  const gRow = [-0.04, -0.02, 0, 0.02, 0.04];
  const mCol = [-0.04, -0.02, 0, 0.02, 0.04];
  const marginGrid: MarginCell[][] = gRow.map((gShock) =>
    mCol.map((mShock) => {
      const drivers = gShock === 0 && mShock === 0 ? baseDrivers : { ...baseDrivers, g1: clamp(g1 + gShock, -0.15, 0.25), ebitMargin: clamp(ebitMargin + mShock, 0.01, 0.6) };
      return { g1: drivers.g1, margin: drivers.ebitMargin, perShare: valueAt(drivers) };
    }),
  );

  const waccShocks = [-0.02, -0.01, 0, 0.01, 0.02];
  const gShocks = [-0.01, -0.005, 0, 0.005, 0.01];
  const sensitivity = waccShocks.map((wShock) =>
    gShocks.map((gShock) => {
      const cellWacc = wacc + wShock;
      const cellG = terminalG + gShock;
      const operating = equityAt(cellWacc, cellG, fcffs, netDebt, minority, shareCount);
      return { wacc: cellWacc, g: cellG, perShare: operating == null ? null : operating + equityStake / shareCount };
    }),
  );

  if (terminalShare != null && terminalShare > 0.6) {
    notes.push({
      kind: "warning",
      text: `Terminal value is ${pct(terminalShare, 0)} of enterprise value, above 60%. The long-run growth rate moves this answer more than the next few years do.`,
    });
  }

  const multiples: CompanyMultiples = {
    pe: latest.pe,
    pb: latest.pb,
    evToEbitda: latest.evToEbitda,
    dividendYield: latest.dividendYield,
  };
  const multipleBits = [
    multiples.pe != null ? `P/E ${multiples.pe.toFixed(2)}` : null,
    multiples.pb != null ? `P/B ${multiples.pb.toFixed(2)}` : null,
    multiples.evToEbitda != null ? `EV/EBITDA ${multiples.evToEbitda.toFixed(2)}` : null,
    multiples.dividendYield != null ? `dividend yield ${pct(multiples.dividendYield)}` : null,
  ].filter((bit): bit is string => bit != null);
  if (multipleBits.length > 0) {
    notes.push({
      kind: "data",
      text: `The statement page's own ratios: ${multipleBits.join(", ")}. These are not a peer comparison. Peer multiples are not invented.`,
    });
  }

  const ordered = [...scenarios].sort((a, b) => a.perShare - b.perShare);
  const seat =
    ordered.length < 3
      ? "One of the side cases could not be solved, so the weighted value uses only the cases that ran."
      : price <= ordered[0].perShare
        ? "The live price sits at or below the bear case."
        : price <= ordered[1].perShare
          ? "The live price sits between the bear case and the middle case."
          : price <= ordered[2].perShare
            ? "The live price sits between the middle case and the bull case."
            : "The live price sits above the bull case.";

  const formulaLines = [
    `FCFF = EBIT × (1 − tax) + D&A − capex − ΔNWC`,
    histFcff != null && num(histDa) && num(latest.capex) && num(histDelta)
      ? `Latest reported check: ${bn(latest.ebit)} × (1 − ${pct(reportedTax!)}) + ${bn(histDa)} − ${bn(latest.capex)} − (${bn(histDelta)}) = ${bn(histFcff)}bn`
      : "Latest FCFF check is incomplete because D&A, capex, working capital, or tax was missing.",
    `Cost of equity = ${pct(market.yield10y)} + ${input.beta.toFixed(2)} × ${pct(input.erp)} = ${pct(ke)}`,
    `After-tax cost of debt = ${pct(kd)} × (1 − ${pct(tax)}) = ${pct(kd * (1 - tax))}`,
    `WACC = ${pct(ke)} × ${pct(equityWeight)} + ${pct(kd * (1 - tax))} × ${pct(debtWeight)} = ${pct(wacc)}`,
    `Terminal value at year 5 = FCFF₅ × (1 + ${pct(terminalG)}) / (${pct(wacc)} − ${pct(terminalG)}) = ${bn(tv)}bn`,
    `Equity = PV of explicit FCFF (${bn(pvExplicit)}) + PV of terminal (${bn(pvTerminal)}) − net debt (${bn(netDebt)}) − minority (${bn(minority)})${equityStake > 0 ? ` + equity earnings (${bn(equityStake)})` : ""} = ${bn(equityValue)}bn`,
    `Base value / share = ${bn(equityValue)}bn / ${sharesText(latest.shares)} = Rs ${rs(perShare)}. Weighted value (25/50/25) = Rs ${rs(weightedPerShare)}`,
    "Year-end discounting. The WACC grid keeps these five cash flows fixed. The growth-and-margin grid rebuilds them. Figures on the page are rounded; the model uses the unrounded inputs.",
  ];

  const signed = (n: number | null) => (n == null ? "—" : `${n >= 0 ? "+" : ""}${pct(n)}`);
  const means = [
    `Weighted fair value is Rs ${rs(weightedPerShare)} against ${priceSource === "live" ? "a live price" : "a page price"} of Rs ${rs(price)} (${signed(weightedUpside)}). Base alone is Rs ${rs(perShare)} (${signed(upside)}).`,
    reverseNote,
    seat,
    `The key bet is year-1 growth of ${pct(g1)} fading to ${pct(terminalG)}, with the operating margin held at the latest reported ${pct(ebitMargin)}. Working capital is ${pct(nwcPct)} of each revenue increase, not zero.`,
    terminalShare != null && terminalShare > 0.6
      ? `Main risk: terminal value is ${pct(terminalShare, 0)} of enterprise value, above 60%, so a small change in long-run growth moves the value more than next year does. Analysis only, not financial advice.`
      : mna
        ? "Main risk: the latest year looks like a deal, so this is not treated as an organic run-rate. Analysis only, not financial advice."
        : "Main risk is the discount rate and the margin staying at the latest year. Analysis only, not financial advice.",
  ];

  const urdu = [
    `Teen nazariye hain: bear 25%, base 50%, bull 25%. Weighted value Rs ${rs(weightedPerShare)} hai. Base value Rs ${rs(perShare)} hai aur ${priceSource === "live" ? "live" : "page"} price Rs ${rs(price)} hai${weightedUpside != null ? `, weighted farq ${signed(weightedUpside)}` : ""}.`,
    `Reported data sirf ${yearsLabel} ka hai. Base margin latest saal ${pct(ebitMargin)} hai. Year-1 growth ${pct(g1)} se terminal ${pct(terminalG)} tak fade karti hai. Working capital zero par nahi rakha, ${pct(nwcPct)} of sales growth. Equity premium ${pct(input.erp)} hai, aur 10 saal ki PIB (${pct(market.yield10y)}) mein Pakistan ka risk pehle se shamil hai.`,
    mna
      ? "Akhri saal deal jaisa lagta hai. Us saal ki growth organic nahi mani. Partial year annualize nahi kiya, kyun ke months page par nahi."
      : "Koi badi deal do saal ke numbers mein nahi dikhi.",
    terminalShare != null && terminalShare > 0.6
      ? `Enterprise value ka ${pct(terminalShare, 0)} terminal value hai, 60% se zyada. Door wala growth rate jawab ko zyada hilata hai.`
      : `Enterprise value ka ${pct(terminalShare, 0)} terminal value hai.`,
    equityStake > 0
      ? `Net income operating profit se bara hai. Woh farq equity earnings maan kar value mein jora gaya hai, ${bn(equityStake)}bn. Operating FCFF mein shamil nahi.`
      : "",
    reverseNote,
    "Yeh analysis hai, financial advice nahi. Jo line page par nahi thi, usay khamoshi se bhar nahi gaya. Peer multiples nahi banaye.",
  ]
    .filter(Boolean)
    .join("\n\n");

  return {
    symbol: pack.symbol,
    name: pack.name,
    industry: pack.industry,
    blocked: null,
    yearsLabel,
    price,
    priceSource,
    shares: latest.shares,
    marketCap,
    pageMarketCap: latest.marketCapPage,
    debt,
    cash,
    netDebt,
    minority,
    rf: market.yield10y,
    rfAsOf: market.yieldAsOf,
    policy: market.policy,
    policyAsOf: market.policyAsOf,
    beta: input.beta,
    erp: input.erp,
    ke,
    kd,
    tax,
    equityWeight,
    debtWeight,
    wacc,
    ebitMargin,
    daPct,
    capexPct,
    nwcPct,
    g1,
    terminalG,
    columns,
    pvExplicit,
    tv,
    pvTerminal,
    ev,
    equityValue,
    perShare,
    upside,
    terminalShare,
    marketEv,
    siteFcf: latest.siteFcf,
    method: "fcff",
    sensitivity,
    marginGrid,
    scenarios,
    weightedPerShare,
    weightedUpside,
    reverseNote,
    multiples,
    notes,
    means,
    formulaLines,
    urdu,
    mna,
  };
}
