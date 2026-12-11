import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { buildDcf, rs } from "./dcf.ts";
import { parseRates, parseStatements, type FiscalYear, type StatementPack } from "./statements.ts";

function table(rows: string[][], years = ["FY2026", "FY2025"]): string {
  const head = `<tr><th></th>${years.map((year) => `<th>${year}</th>`).join("")}</tr>`;
  const body = rows
    .map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`)
    .join("");
  return `<table>${head}${body}</table>`;
}

function packFrom(html: string, symbol = "TEST"): StatementPack {
  const parsed = parseStatements(symbol, html);
  if ("error" in parsed) throw new Error(parsed.error);
  return parsed.pack;
}

const cementHtml = `
<script type="application/ld+json">{"@type":"Corporation","name":"Test Cement","industry":"CEMENT"}</script>
${table([
  ["Total Revenue", "110", "100"],
  ["Operating Income (EBIT)", "22", "20"],
  ["Interest Expense", "-2", "-2"],
  ["Pre-Tax Income", "20", "18"],
  ["Income Tax", "-5", "-4.5"],
  ["Net Income", "15", "13.5"],
  ["EBITDA", "27", "24"],
  ["Depreciation", "-5", "-4"],
])}
${table([
  ["Cash & Equivalents", "5", "4"],
  ["Short-Term Investments", "0", "0"],
  ["PP&E (Net)", "50", "48"],
  ["Goodwill", "0", "0"],
  ["Total Assets", "80", "70"],
  ["Short-Term Debt", "0", "0"],
  ["Current Portion of LT Debt", "0", "0"],
  ["Long-Term Debt", "20", "20"],
  ["Total Equity", "40", "36"],
  ["Minority Interest", "0", "0"],
])}
${table([
  ["Depreciation & Amortization", "5", "4"],
  ["Changes in Working Capital", "1", "1"],
  ["Cash from Operations", "16", "14"],
  ["Capital Expenditures", "-8", "-6"],
  ["Purchase/Sale of Business", "0", "0"],
  ["Free Cash Flow", "8", "8"],
])}
${table([
  ["Total Shares Outstanding", "10", "10"],
  ["Total Debt", "20", "20"],
  ["Market Cap", "140", "130"],
])}
${table([["Effective Interest Rate", "10%"]], ["FY2026"])}
`;

describe("statement parser", () => {
  it("reads two fiscal years and ignores the page free-cash-flow as a label only", () => {
    const pack = packFrom(cementHtml);
    const year = pack.years[0];
    assert.equal(pack.industry, "CEMENT");
    assert.equal(year.year, 2026);
    assert.equal(year.revenue, 110);
    assert.equal(year.ebit, 22);
    assert.equal(year.interestExpense, 2);
    assert.equal(year.tax, 5);
    assert.equal(year.da, 5);
    assert.equal(year.capex, 8);
    assert.equal(year.wcCash, 1);
    assert.equal(year.shares, 10);
    assert.equal(year.effectiveInterest, 0.1);
    assert.equal(year.siteFcf, 8);
    assert.equal(year.ltDebt, 20);
  });
});

describe("dcf identities", () => {
  const market = {
    price: 15,
    priceSource: "live" as const,
    policy: 0.1,
    policyAsOf: "test",
    yield10y: 0.1,
    yieldAsOf: "test",
  };

  it("ties enterprise value, equity, per share, and the heatmap center", () => {
    const report = buildDcf(packFrom(cementHtml), market, { beta: 1, erp: 0.05, terminalG: 0.045, growthOverride: null });
    assert.equal(report.blocked, null);
    assert.equal(report.mna, false);
    assert.ok(Math.abs((report.g1 ?? 0) - 0.1) < 1e-9);
    assert.ok(Math.abs((report.tax ?? 0) - 0.25) < 1e-9);
    assert.ok(Math.abs((report.ebitMargin ?? 0) - 0.2) < 1e-9);
    const wacc = 0.15 * (150 / 170) + 0.1 * 0.75 * (20 / 170);
    assert.ok(Math.abs((report.wacc ?? 0) - wacc) < 1e-9);
    assert.ok(Math.abs((report.netDebt ?? 0) - 15) < 1e-9);
    assert.ok(report.wacc != null && report.ev != null && report.perShare != null);
    assert.ok(Math.abs(report.pvExplicit! + report.pvTerminal! - report.ev) < 1e-6);
    assert.ok(Math.abs(report.ev - report.netDebt! - report.minority! - report.equityValue!) < 1e-6);
    assert.ok(Math.abs(report.equityValue! / report.shares! - report.perShare) < 1e-6);
    const center = report.sensitivity[2][2];
    assert.equal(rs(center.perShare), rs(report.perShare));
    assert.equal(report.scenarios.length, 3);
    assert.equal(report.scenarios[1].name, "Base");
    assert.ok(Math.abs(report.scenarios[1].perShare - report.perShare!) < 1e-6);
    const weighted = report.scenarios.reduce((sum, item) => sum + item.perShare * item.weight, 0);
    assert.ok(Math.abs(weighted - report.weightedPerShare!) < 1e-6);
    assert.equal(rs(report.marginGrid[2][2].perShare), rs(report.perShare));
    assert.ok((report.nwcPct ?? 0) > 0);
    assert.ok(report.reverseNote.length > 20);
    const forecast = report.columns.filter((column) => !column.actual);
    assert.equal(forecast.length, 5);
    for (const column of forecast) {
      const again = column.ebit! * (1 - report.tax!) + column.da! - column.capex! - column.deltaNwc!;
      assert.ok(Math.abs(again - column.fcff!) < 1e-6);
    }
    let rev = report.columns[0].revenue!;
    for (let i = 1; i < report.columns.length; i++) {
      rev *= 1 + report.columns[i].growth!;
      assert.ok(Math.abs(rev - report.columns[i].revenue!) / rev < 1e-9);
    }
    assert.notEqual(report.columns[0].fcff, report.siteFcf);
  });

  it("adds persistent earnings that sit above operating profit", () => {
    const plain = buildDcf(packFrom(cementHtml), market, { beta: 1, erp: 0.05, terminalG: 0.045, growthOverride: null });
    const held = cementHtml
      .replace("<td>Net Income</td><td>15</td><td>13.5</td>", "<td>Net Income</td><td>40</td><td>36</td>");
    const report = buildDcf(packFrom(held), market, { beta: 1, erp: 0.05, terminalG: 0.045, growthOverride: null });
    assert.ok(report.perShare != null && plain.perShare != null && report.perShare > plain.perShare + 1);
    assert.ok(Math.abs(report.ev! - report.netDebt! - report.minority! - report.equityValue!) < 1e-6);
    assert.equal(rs(report.sensitivity[2][2].perShare), rs(report.perShare));
    assert.ok(report.notes.some((note) => /associate/i.test(note.text)));
  });

  it("does not treat an acquisition year as organic growth", () => {
    const html = cementHtml
      .replace("<td>Goodwill</td><td>0</td><td>0</td>", "<td>Goodwill</td><td>40</td><td>0</td>")
      .replace("<td>Total Revenue</td><td>110</td><td>100</td>", "<td>Total Revenue</td><td>100</td><td>80</td>")
      .replace("<td>Operating Income (EBIT)</td><td>22</td><td>20</td>", "<td>Operating Income (EBIT)</td><td>20</td><td>16</td>");
    const report = buildDcf(packFrom(html), market, { beta: 1, erp: 0.05, terminalG: 0.045, growthOverride: null });
    assert.equal(report.mna, true);
    assert.ok(Math.abs((report.g1 ?? 0) - 0.06) < 1e-9);
  });

  it("does not add the current portion when it is already inside short-term debt", () => {
    const html = cementHtml
      .replace("<td>Short-Term Debt</td><td>0</td><td>0</td>", "<td>Short-Term Debt</td><td>8</td><td>8</td>")
      .replace("<td>Current Portion of LT Debt</td><td>0</td><td>0</td>", "<td>Current Portion of LT Debt</td><td>3</td><td>3</td>")
      .replace("<td>Long-Term Debt</td><td>20</td><td>20</td>", "<td>Long-Term Debt</td><td>12</td><td>12</td>")
      .replace("<td>Total Debt</td><td>20</td><td>20</td>", "<td>Total Debt</td><td>20</td><td>20</td>");
    const report = buildDcf(packFrom(html), market, { beta: 1, erp: 0.05, terminalG: 0.045, growthOverride: null });
    assert.ok(Math.abs((report.debt ?? 0) - 20) < 1e-6);
    assert.ok(report.notes.some((note) => /not added again/i.test(note.text)));
  });

  it("values banks and insurers on residual income, not factory cash flow", () => {
    const bank = cementHtml.replace('industry":"CEMENT"', 'industry":"COMMERCIAL BANKS"');
    const report = buildDcf(packFrom(bank, "HBL"), market, { beta: 1, erp: 0.05, terminalG: 0.045, growthOverride: null });
    assert.equal(report.blocked, null);
    assert.equal(report.method, "equity");
    assert.ok(report.perShare != null && report.perShare > 0);
    assert.equal(report.columns.length, 0);
    assert.ok(report.formulaLines.some((line) => /book equity/i.test(line)));
    const insurer = cementHtml.replace("Test Cement", "Test Insurance").replace("CEMENT", "LIFE INSURANCE");
    const other = buildDcf(packFrom(insurer), market, { beta: 1, erp: 0.05, terminalG: 0.045, growthOverride: null });
    assert.equal(other.method, "equity");
    assert.ok(other.perShare != null && other.perShare > 0);
  });
});

describe("live statement page", () => {
  it("parses the saved MLCF page when the fixture is present", () => {
    if (!existsSync("/tmp/psxt.html")) return;
    const html = readFileSync("/tmp/psxt.html", "utf8");
    const parsed = parseStatements("MLCF", html);
    if ("error" in parsed) assert.fail(parsed.error);
    const year: FiscalYear = parsed.pack.years[0];
    assert.equal(parsed.pack.industry, "CEMENT");
    assert.ok(Math.abs((year.revenue ?? 0) - 85.15e9) < 1e6);
    assert.equal(year.shares, 1_047_562_608);
    assert.ok((year.goodwill ?? 0) > 30e9);
    const report = buildDcf(
      parsed.pack,
      { price: 88.83, priceSource: "live", policy: 0.115, policyAsOf: "Since Apr 2026", yield10y: 0.1282, yieldAsOf: "23 Oct 2026" },
      { beta: 1, erp: 0.05, terminalG: 0.045, growthOverride: null },
    );
    assert.equal(report.blocked, null);
    assert.equal(report.mna, true);
    assert.ok(Math.abs((report.g1 ?? 0) - 0.06) < 1e-9);
    assert.ok(report.perShare != null && Number.isFinite(report.perShare));
    assert.equal(rs(report.sensitivity[2][2].perShare), rs(report.perShare));
    assert.equal(report.scenarios.length, 3);
    assert.equal(rs(report.marginGrid[2][2].perShare), rs(report.perShare));
    assert.ok(report.multiples.pe != null && Math.abs(report.multiples.pe - 9.42) < 1e-9);
    assert.notEqual(bnClose(report.columns[0].fcff), bnClose(report.siteFcf));
  });

  it("reads the saved rate card when present", () => {
    if (!existsSync("/tmp/rates.html")) return;
    const rates = parseRates(readFileSync("/tmp/rates.html", "utf8"));
    assert.ok(Math.abs((rates.policy ?? 0) - 0.115) < 1e-9);
    assert.ok(Math.abs((rates.yield10y ?? 0) - 0.1282) < 1e-9);
    assert.match(rates.yieldAsOf, /2026/);
  });
});

function bnClose(n: number | null): string {
  if (n == null) return "";
  return (n / 1e9).toFixed(2);
}
