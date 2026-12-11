import { useEffect, useMemo, useState } from "react";
import { Download } from "lucide-react";
import { buildDcf, bn, pct, rs, DEFAULT_ASSUMPTIONS, type DcfReport, type Note } from "@/lib/dcf";
import { downloadDcfJpeg } from "@/lib/dcf-jpeg";
import type { FinTable, FundamentalBoard, MetricGroup, Pair } from "@/lib/fundamental-board";
import { getFundamentalBoard, getFundamentals, type FundamentalsPayload } from "@/lib/fundamentals.functions";
import { formatPx } from "@/lib/format";
import { getUniverse } from "@/lib/psx.functions";

const gold = "btn-primary inline-flex h-10 items-center justify-center gap-2 rounded-md px-3 text-sm font-semibold disabled:opacity-50";
const quiet = "btn-secondary inline-flex h-10 items-center justify-center gap-2 rounded-md px-3 text-sm font-medium disabled:opacity-50";

function tagClass(kind: Note["kind"]): string {
  if (kind === "warning") return "text-down";
  if (kind === "assumption") return "text-accent";
  return "text-impulse";
}

function heatTone(perShare: number | null, price: number | null): string {
  if (perShare == null || price == null || price <= 0) return "#eef2f6";
  const gap = perShare / price - 1;
  if (gap >= 0.15) return "#a5d6a7";
  if (gap >= 0) return "#c8e6c9";
  if (gap >= -0.1) return "#ffe082";
  if (gap >= -0.2) return "#ffcc80";
  return "#ef9a9a";
}

function shortYear(label: string): string {
  const match = /FY\d{2}(\d{2})/.exec(label);
  return match ? `FY${match[1]}` : label;
}

function discountFactor(wacc: number | null, yearIndex: number): string {
  if (wacc == null) return "—";
  return (1 / (1 + wacc) ** yearIndex).toFixed(3);
}

function Heatmap({ report }: { report: DcfReport }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-center text-xs">
        <caption className="sr-only">Fair value per share. Rows are WACC, columns are terminal growth. The boxed cell is this run.</caption>
        <thead>
          <tr className="text-white">
            <th className="bg-accent px-2 py-1.5 text-left font-medium">WACC \ g</th>
            {report.sensitivity[0]?.map((cell) => (
              <th key={cell.g} className="bg-accent px-2 py-1.5 font-medium">
                {pct(cell.g, 1)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {report.sensitivity.map((row, r) => (
            <tr key={row[0]?.wacc ?? r}>
              <th className="bg-[#f4f0fa] px-2 py-1.5 text-left font-medium text-fg">{pct(row[0]?.wacc, 1)}</th>
              {row.map((cell, c) => {
                const center = r === 2 && c === 2;
                return (
                  <td
                    key={cell.g}
                    className={`px-2 py-1.5 font-mono text-fg ${center ? "font-semibold ring-2 ring-[#1c2836] ring-inset" : ""}`}
                    style={{ background: heatTone(cell.perShare, report.price) }}
                  >
                    {cell.perShare == null ? "—" : Math.round(cell.perShare)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs leading-4 text-muted">
        Green = above the price. Yellow = within 10% below. Red = more than 10% below. The box is this run. Explicit cash flows stay fixed.
      </p>
    </div>
  );
}

function MarginHeat({ report }: { report: DcfReport }) {
  if (report.marginGrid.length === 0) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-center text-xs">
        <caption className="sr-only">Fair value per share. Rows are year-1 growth, columns are operating margin. The boxed cell is the base case.</caption>
        <thead>
          <tr className="text-white">
            <th className="bg-accent px-2 py-1.5 text-left font-medium">Growth \ margin</th>
            {report.marginGrid[0]?.map((cell) => (
              <th key={cell.margin} className="bg-accent px-2 py-1.5 font-medium">
                {pct(cell.margin, 1)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {report.marginGrid.map((row, r) => (
            <tr key={row[0]?.g1 ?? r}>
              <th className="bg-[#f4f0fa] px-2 py-1.5 text-left font-medium text-fg">{pct(row[0]?.g1, 1)}</th>
              {row.map((cell, c) => {
                const center = r === 2 && c === 2;
                return (
                  <td
                    key={cell.margin}
                    className={`px-2 py-1.5 font-mono text-fg ${center ? "font-semibold ring-2 ring-[#1c2836] ring-inset" : ""}`}
                    style={{ background: heatTone(cell.perShare, report.price) }}
                  >
                    {cell.perShare == null ? "—" : Math.round(cell.perShare)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs leading-4 text-muted">This grid rebuilds the cash flows. The box is the base case, not the weighted value.</p>
    </div>
  );
}

function FcfChart({ report }: { report: DcfReport }) {
  const cols = report.columns.filter((column) => column.fcff != null);
  const max = Math.max(...cols.map((column) => column.fcff ?? 0), 1);
  const w = 560;
  const h = 230;
  const padL = 36;
  const padB = 32;
  const padT = 18;
  const padR = 8;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const gap = 10;
  const bw = cols.length > 0 ? (innerW - gap * (cols.length - 1)) / cols.length : 0;
  const yOf = (value: number) => padT + innerH - (value / max) * innerH;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-56 w-full" role="img" aria-label="Free cash flow, reported year against the projection">
      {[0, 0.5, 1].map((tick) => (
        <g key={tick}>
          <line x1={padL} x2={w - padR} y1={yOf(max * tick)} y2={yOf(max * tick)} stroke="#e3eaf1" />
          <text x={padL - 6} y={yOf(max * tick) + 4} textAnchor="end" fontSize="10" fill="#5d6d80">
            {bn(max * tick, 0)}
          </text>
        </g>
      ))}
      {cols.map((column, i) => {
        const value = column.fcff ?? 0;
        const x = padL + i * (bw + gap);
        const y = yOf(value);
        return (
          <g key={column.label}>
            <rect x={x} y={y} width={bw} height={Math.max(0, yOf(0) - y)} fill={column.actual ? "#8fb8dc" : "#148f78"} rx="2" />
            <text x={x + bw / 2} y={y - 4} textAnchor="middle" fontSize="10" fill="#1c2836">
              {bn(value, 1)}
            </text>
            <text x={x + bw / 2} y={h - 10} textAnchor="middle" fontSize="10" fill="#5d6d80">
              {shortYear(column.label)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function BridgeChart({ report }: { report: DcfReport }) {
  const pv = report.pvExplicit ?? 0;
  const term = report.pvTerminal ?? 0;
  const ev = report.ev ?? 0;
  const debt = report.debt ?? 0;
  const cash = report.cash ?? 0;
  const minority = report.minority ?? 0;
  const equity = report.equityValue ?? 0;
  const steps = [
    { label: ["PV", "FCFF"], start: 0, end: pv, tag: `+${bn(pv, 0)}`, fill: "#1a9a78" },
    { label: ["PV", "term."], start: pv, end: pv + term, tag: `+${bn(term, 0)}`, fill: "#163a63" },
    { label: ["Enterprise", "Value"], start: 0, end: ev, tag: bn(ev, 0), fill: "#163a63" },
    { label: ["Less", "debt"], start: ev - debt, end: ev, tag: `−${bn(debt, 0)}`, fill: "#d24b4b" },
    { label: ["Plus", "cash"], start: ev - debt, end: ev - debt + cash, tag: `+${bn(cash, 0)}`, fill: "#e0a23a" },
    { label: ["Minority", ""], start: ev - debt + cash - minority, end: ev - debt + cash, tag: `−${bn(minority, 0)}`, fill: "#c47b2b" },
    { label: ["Equity", "Value"], start: 0, end: equity, tag: bn(equity, 0), fill: "#6a4c9a" },
  ];
  const hi = Math.max(ev, equity, pv + term, 1);
  const lo = Math.min(0, equity, ev - debt);
  const span = hi - lo || 1;
  const w = 560;
  const h = 230;
  const padL = 8;
  const padB = 36;
  const padT = 18;
  const innerH = h - padT - padB;
  const gap = 8;
  const bw = (w - padL * 2 - gap * (steps.length - 1)) / steps.length;
  const yOf = (value: number) => padT + ((hi - value) / span) * innerH;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-56 w-full" role="img" aria-label="Bridge from enterprise value to equity value">
      <line x1={padL} x2={w - padL} y1={yOf(0)} y2={yOf(0)} stroke="#d3dde8" />
      {steps.map((step, i) => {
        const x = padL + i * (bw + gap);
        const top = yOf(Math.max(step.start, step.end));
        const bar = Math.max(2, Math.abs(yOf(step.start) - yOf(step.end)));
        return (
          <g key={step.label.join("-")}>
            <rect x={x} y={top} width={bw} height={bar} fill={step.fill} rx="2" />
            <text x={x + bw / 2} y={top - 4} textAnchor="middle" fontSize="10" fill="#1c2836">
              {step.tag}
            </text>
            <text x={x + bw / 2} y={h - 22} textAnchor="middle" fontSize="10" fill="#5d6d80">
              {step.label[0]}
            </text>
            <text x={x + bw / 2} y={h - 10} textAnchor="middle" fontSize="10" fill="#5d6d80">
              {step.label[1]}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function ComboChart({ report }: { report: DcfReport }) {
  const cols = report.columns;
  const max = Math.max(...cols.map((column) => Math.max(column.revenue ?? 0, column.ebitda ?? 0)), 1);
  const marginOf = (column: DcfReport["columns"][number]) =>
    column.revenue && column.ebitda != null ? column.ebitda / column.revenue : column.ebitMargin;
  const marginMax = Math.max(0.5, ...cols.map((column) => marginOf(column) ?? 0));
  const w = 640;
  const h = 250;
  const padL = 36;
  const padR = 36;
  const padB = 32;
  const padT = 16;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const gap = 12;
  const slot = cols.length > 0 ? (innerW - gap * (cols.length - 1)) / cols.length : 0;
  const bw = slot * 0.36;
  const yOf = (value: number) => padT + innerH - (value / max) * innerH;
  const yMargin = (value: number) => padT + innerH - (value / marginMax) * innerH;
  const points = cols
    .map((column, i) => {
      const margin = marginOf(column);
      if (margin == null) return null;
      const x = padL + i * (slot + gap) + slot / 2;
      return `${x},${yMargin(margin)}`;
    })
    .filter(Boolean)
    .join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-56 w-full" role="img" aria-label="Revenue, EBITDA and operating margin">
      {[0, 0.5, 1].map((tick) => (
        <line key={tick} x1={padL} x2={w - padR} y1={yOf(max * tick)} y2={yOf(max * tick)} stroke="#e3eaf1" />
      ))}
      {cols.map((column, i) => {
        const x = padL + i * (slot + gap);
        const rev = column.revenue ?? 0;
        const ebitda = column.ebitda ?? 0;
        return (
          <g key={column.label}>
            <rect x={x + slot / 2 - bw - 1} y={yOf(rev)} width={bw} height={Math.max(0, yOf(0) - yOf(rev))} fill="#8fb8dc" rx="1" />
            <rect x={x + slot / 2 + 1} y={yOf(ebitda)} width={bw} height={Math.max(0, yOf(0) - yOf(ebitda))} fill="#e07a3d" rx="1" />
            <text x={x + slot / 2} y={yOf(rev) - 4} textAnchor="middle" fontSize="10" fill="#1c2836">
              {bn(rev, 0)}
            </text>
            <text x={x + slot / 2} y={h - 10} textAnchor="middle" fontSize="10" fill="#5d6d80">
              {shortYear(column.label)}
            </text>
          </g>
        );
      })}
      <polyline points={points} fill="none" stroke="#0f6e78" strokeWidth="2" />
      {cols.map((column, i) => {
        const margin = marginOf(column);
        return margin == null ? null : (
          <circle key={`${column.label}-m`} cx={padL + i * (slot + gap) + slot / 2} cy={yMargin(margin)} r="3" fill="#0f6e78" />
        );
      })}
    </svg>
  );
}

function ReportSheet({ report }: { report: DcfReport }) {
  if (report.blocked || report.perShare == null) {
    return (
      <section className="rounded-md border border-line bg-surface p-4">
        <h2 className="text-lg font-semibold">No FCFF value</h2>
        <p className="mt-2 text-sm leading-6">{report.blocked?.reason}</p>
        <p className="mt-4 whitespace-pre-wrap text-sm leading-6 text-fg" lang="ur">
          {report.urdu}
        </p>
        <p className="mt-4 text-xs text-muted">Analysis only, not financial advice.</p>
      </section>
    );
  }

  const cards = [
    { label: "Market price", value: report.price == null ? "—" : `Rs ${rs(report.price)}`, bg: "#3d7eae" },
    { label: "DCF fair value", value: `Rs ${rs(report.perShare)}`, bg: "#146578" },
    {
      label: "Upside / (downside)",
      value: report.upside == null ? "—" : `${report.upside >= 0 ? "+" : ""}${pct(report.upside, 0)}`,
      bg: "#e07a3d",
    },
    { label: "DCF Enterprise Value", value: `${bn(report.ev, 0)} bn`, bg: "#1a3d6e" },
    { label: "Market Enterprise Value", value: `${bn(report.marketEv, 0)} bn`, bg: "#6a4c9a" },
  ];
  const multipleBits = [
    report.multiples.pe != null ? `P/E ${report.multiples.pe.toFixed(2)}` : null,
    report.multiples.pb != null ? `P/B ${report.multiples.pb.toFixed(2)}` : null,
    report.multiples.evToEbitda != null ? `EV/EBITDA ${report.multiples.evToEbitda.toFixed(2)}` : null,
    report.multiples.dividendYield != null ? `Dividend yield ${pct(report.multiples.dividendYield)}` : null,
  ].filter((bit): bit is string => bit != null);
  const forecast = report.columns.filter((column) => !column.actual);
  const context = report.mna
    ? "Context: the latest year looks like an acquisition or a fuller consolidation. That growth is not treated as organic, and a partial year was not annualized."
    : `Context: only ${report.yearsLabel} are on the source. Later years, beta, the equity premium, and terminal growth are assumptions, not company guidance.`;
  const tableRows: { label: string; cells: string[]; strong?: boolean }[] = [
    {
      label: "Revenue (growth)",
      cells: forecast.map((column) => `${bn(column.revenue, 1)} (${column.growth != null && column.growth >= 0 ? "+" : ""}${pct(column.growth, 0)})`),
    },
    { label: "EBITDA (margin)", cells: forecast.map((column) => `${bn(column.ebitda, 1)} (${pct(column.ebitMargin, 1)})`) },
    {
      label: "EBIT × (1 − tax)",
      cells: forecast.map((column) => bn(column.ebit != null && report.tax != null ? column.ebit * (1 - report.tax) : null, 1)),
    },
    { label: "+ Depreciation", cells: forecast.map((column) => bn(column.da, 1)) },
    { label: "− Capex", cells: forecast.map((column) => (column.capex == null ? "—" : `(${bn(column.capex, 1)})`)) },
    {
      label: "− Working capital",
      cells: forecast.map((column) => (column.deltaNwc == null ? "—" : column.deltaNwc >= 0 ? `(${bn(column.deltaNwc, 1)})` : bn(column.deltaNwc, 1))),
    },
    { label: "= FCFF", cells: forecast.map((column) => bn(column.fcff, 1)), strong: true },
    { label: `Discount factor @${pct(report.wacc, 1)}`, cells: forecast.map((_, index) => discountFactor(report.wacc, index + 1)) },
    { label: "PV of FCFF", cells: forecast.map((column) => bn(column.pv, 1)) },
  ];

  return (
    <div className="flex flex-col gap-4">
      <article className="overflow-hidden rounded-md border border-[#d5deea] bg-white shadow-sm">
        <header className="bg-[#0c2340] px-4 py-4 text-white sm:px-5">
          <h2 className="text-xl font-semibold leading-tight sm:text-2xl">
            {report.name || report.symbol} <span className="font-medium">(PSX: {report.symbol})</span> — DCF & Enterprise Value
          </h2>
          <p className="mt-2 text-xs text-[#d5deea] sm:text-sm">
            One-page valuation | Reported {report.yearsLabel} | {report.priceSource === "live" ? "Live price" : "Price"} Rs {rs(report.price)} | PKR bn unless stated
          </p>
          <p className="mt-1 text-xs leading-5 text-[#9fb4cc]">{context}</p>
          {multipleBits.length > 0 ? (
            <p className="mt-1 text-xs leading-5 text-[#d5deea]">Company ratios on the statement page, not peers: {multipleBits.join(" · ")}</p>
          ) : null}
        </header>

        <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-3 lg:grid-cols-5 sm:p-4">
          {cards.map((card) => (
            <div key={card.label} className="rounded-md px-3 py-3 text-center text-white" style={{ background: card.bg }}>
              <p className="text-xs font-medium sm:text-xs">{card.label}</p>
              <p className="mt-1 font-mono text-xl font-semibold sm:text-2xl">{card.value}</p>
            </div>
          ))}
        </div>

        <div className="grid gap-4 px-3 pb-2 lg:grid-cols-2 sm:px-4">
          <section>
            <h3 className="text-sm font-semibold text-fg">Free cash flow: reported vs projection</h3>
            <p className="mt-1 flex items-center gap-3 text-xs text-muted">
              <span className="inline-flex items-center gap-1"><span className="inline-block size-2.5 bg-[#8fb8dc]" /> Reported FCF</span>
              <span className="inline-flex items-center gap-1"><span className="inline-block size-2.5 bg-[#148f78]" /> Projected FCFF</span>
            </p>
            <FcfChart report={report} />
          </section>
          <section>
            <h3 className="text-sm font-semibold text-fg">Bridge: Enterprise Value → Equity Value</h3>
            <BridgeChart report={report} />
          </section>
        </div>

        <div className="overflow-x-auto px-3 pb-4 sm:px-4">
          <table className="w-full min-w-[40rem] border-collapse text-right text-xs">
            <caption className="sr-only">Five explicit forecast years. The first reported year is the pale bar, not a forecast column.</caption>
            <thead>
              <tr className="bg-[#12315a] text-white">
                <th className="px-2 py-2 text-left font-medium">PKR bn</th>
                {forecast.map((column) => (
                  <th key={column.label} className="px-2 py-2 font-medium">
                    {shortYear(column.label)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tableRows.map((row) => (
                <tr key={row.label} className={`border-b border-[#e6eef5] ${row.strong ? "bg-[#f3f7fb] font-semibold" : ""}`}>
                  <th className="px-2 py-1.5 text-left font-medium text-fg">{row.label}</th>
                  {row.cells.map((cell, index) => (
                    <td key={forecast[index]?.label ?? index} className="px-2 py-1.5 font-mono">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="grid gap-3 px-3 pb-4 lg:grid-cols-2 sm:px-4">
          <section className="overflow-hidden rounded-md border border-[#b7ddd4]">
            <h3 className="bg-[#146578] px-3 py-2 text-sm font-semibold text-white">Formulas & key numbers</h3>
            <ul className="flex flex-col gap-1.5 bg-[#f4fbf8] px-3 py-3 text-xs leading-5 text-fg">
              {report.formulaLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
          <section className="overflow-hidden rounded-md border border-[#d9d0ea]">
            <h3 className="bg-accent px-3 py-2 text-sm font-semibold text-white">Sensitivity: fair value per share (Rs)</h3>
            <div className="bg-white px-3 py-3">
              <Heatmap report={report} />
              {report.terminalShare != null ? (
                <p className="mt-2 text-xs leading-4 text-muted">
                  Green = above the price. Yellow = within 10% below. Red = more than 10% below.
                  {report.terminalShare > 0.6
                    ? ` Terminal value is ${pct(report.terminalShare, 0)} of enterprise value. Because debt is large next to the market cap, a small change in enterprise value moves the per-share value.`
                    : ` Terminal value is ${pct(report.terminalShare, 0)} of enterprise value.`}
                </p>
              ) : null}
            </div>
          </section>
        </div>

        <div className="grid items-start gap-3 px-3 pb-4 lg:grid-cols-2 sm:px-4">
          <section>
            <h3 className="text-sm font-semibold text-fg">Revenue, EBITDA & margin</h3>
            <p className="mt-1 flex flex-wrap items-center gap-3 text-xs text-muted">
              <span className="inline-flex items-center gap-1"><span className="inline-block size-2.5 bg-[#8fb8dc]" /> Revenue</span>
              <span className="inline-flex items-center gap-1"><span className="inline-block size-2.5 bg-[#e07a3d]" /> EBITDA</span>
              <span className="inline-flex items-center gap-1"><span className="inline-block size-2.5 rounded-full bg-accent" /> EBITDA margin</span>
            </p>
            <ComboChart report={report} />
          </section>
          <section className="rounded-md border-2 border-[#e07a3d]">
            <h3 className="border-b border-[#f0c7a8] px-3 py-2 text-sm font-semibold text-[#c45b24]">What this means for you</h3>
            <ol className="flex list-decimal flex-col gap-2 px-7 py-3 text-sm leading-6 text-fg">
              {report.means.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ol>
          </section>
        </div>

        <p className="border-t border-[#e6eef5] px-4 py-2 text-xs leading-4 text-muted">
          Sources: published annual figures for {report.symbol} ({report.yearsLabel}), {report.priceSource === "live" ? "live share price" : "price as noted"}, 10-year PIB yield {pct(report.rf)} {report.rfAsOf}. Policy rate {pct(report.policy)} is context only. Beta, equity premium, forward growth and flat margins are assumptions. Analysis only, not financial advice.
        </p>
        {report.scenarios.length > 0 || report.marginGrid.length > 0 ? (
          <div className="border-t border-[#e6eef5] px-4 py-3">
            {report.scenarios.length > 0 ? (
              <p className="text-xs leading-5 text-fg">
                Same cash-flow model, three cases:{" "}
                {report.scenarios.map((item) => `${item.name} ${pct(item.weight, 0)} Rs ${rs(item.perShare)}`).join(" · ")}
                {report.weightedPerShare != null ? ` · Weighted Rs ${rs(report.weightedPerShare)}` : ""}
              </p>
            ) : null}
            {report.reverseNote ? <p className="mt-1 text-xs leading-5 text-muted">{report.reverseNote}</p> : null}
            {report.marginGrid.length > 0 ? (
              <div className="mt-3">
                <h3 className="mb-2 text-sm font-semibold text-fg">Year-1 growth vs operating margin</h3>
                <MarginHeat report={report} />
              </div>
            ) : null}
          </div>
        ) : null}
      </article>

      <section className="rounded-md border border-line bg-surface p-3">
        <h3 className="text-sm font-semibold">Where the numbers came from</h3>
        <ul className="mt-2 flex flex-col gap-2">
          {report.notes.map((note) => (
            <li key={note.text} className="text-xs leading-5">
              <span className={`mr-2 font-semibold uppercase ${tagClass(note.kind)}`}>{note.kind}</span>
              {note.text}
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-md border border-[#d7c48a] tint-warn p-4">
        <h3 className="text-sm font-semibold">Roman Urdu note</h3>
        <p className="mt-2 whitespace-pre-wrap text-sm leading-7" lang="ur">
          {report.urdu}
        </p>
      </section>
    </div>
  );
}

function money(raw: string, scale = 1): string {
  const n = Number(raw.replace(/,/g, "")) * scale;
  if (!Number.isFinite(n)) return raw;
  const abs = Math.abs(n);
  const body = abs >= 1e12 ? `${(n / 1e12).toFixed(2)} tn` : abs >= 1e9 ? `${(n / 1e9).toFixed(2)} bn` : abs >= 1e6 ? `${(n / 1e6).toFixed(2)} m` : n.toLocaleString("en-PK");
  return `Rs ${body}`;
}

function equityText(item: Pair): string {
  if (/market cap/i.test(item.label)) return money(item.value, 1000);
  if (/^shares$/i.test(item.label) || /free float$/i.test(item.label)) {
    const n = Number(item.value.replace(/,/g, ""));
    if (!Number.isFinite(n)) return item.value;
    return n >= 1e9 ? `${(n / 1e9).toFixed(2)} bn` : n.toLocaleString("en-PK");
  }
  return item.value;
}

function MetricGrid({ group }: { group: MetricGroup }) {
  return (
    <section className="rounded-2xl border border-line bg-surface p-3.5 shadow-sm">
      <h3 className="text-sm font-semibold">{group.title}</h3>
      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {group.items.map((item) => (
          <div key={item.label} className="min-w-0 rounded-xl bg-bg px-3 py-2">
            <dt className="text-xs text-muted">{item.label}</dt>
            <dd className="font-mono text-sm font-medium">{item.value}</dd>
            {item.period ? <p className="text-xs leading-4 text-muted">{item.period}</p> : null}
          </div>
        ))}
      </dl>
    </section>
  );
}

function FinTableView({ table, caption }: { table: FinTable; caption: string }) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-line bg-surface">
      {table.title ? <h3 className="px-3.5 pt-3 text-sm font-semibold">{table.title}</h3> : null}
      <p className="px-3.5 pt-1 text-xs text-muted">{caption}</p>
      <table className="mt-1 w-full border-collapse text-sm">
        <thead>
          <tr>
            <th className="px-3 py-2 text-left text-xs font-medium text-muted" />
            {table.headers.map((header) => (
              <th key={header} className="px-2 py-2 text-right text-xs font-medium text-muted">{header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => (
            <tr key={row.label}>
              <td className="border-t border-line px-3 py-2">{row.label}</td>
              {row.cells.map((cell, index) => (
                <td key={`${row.label}-${index}`} className="border-t border-line px-2 py-2 text-right font-mono">{cell || "—"}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ownerFinancials(payload: FundamentalsPayload): FinTable | null {
  const years = payload.pack.years.filter((year) => year.revenue != null || year.netIncome != null).slice(0, 4);
  if (years.length === 0) return null;
  const eps = (year: (typeof years)[number]) =>
    year.netIncome != null && year.shares != null && year.shares > 0 ? (year.netIncome / year.shares).toFixed(2) : "—";
  const rows = [
    { label: "Revenue (bn)", cells: years.map((year) => bn(year.revenue)) },
    { label: "EBIT (bn)", cells: years.map((year) => bn(year.ebit)) },
    { label: "Net income (bn)", cells: years.map((year) => bn(year.netIncome)) },
    { label: "EPS", cells: years.map(eps) },
    { label: "Free cash flow (bn)", cells: years.map((year) => bn(year.siteFcf)) },
  ].filter((row) => row.cells.some((value) => value !== "—"));
  return { title: "Owner accounts", headers: years.map((year) => String(year.year)), rows };
}

function ownerRatios(payload: FundamentalsPayload): { label: string; value: string }[] {
  const year = payload.pack.years[0];
  if (!year) return [];
  const items: { label: string; value: string }[] = [];
  if (year.revenue != null && year.revenue > 0 && year.ebit != null) items.push({ label: "EBIT margin", value: pct(year.ebit / year.revenue) });
  if (year.revenue != null && year.revenue > 0 && year.netIncome != null) items.push({ label: "Net margin", value: pct(year.netIncome / year.revenue) });
  if (year.revenue != null && year.revenue > 0 && year.siteFcf != null) items.push({ label: "FCF margin", value: pct(year.siteFcf / year.revenue) });
  if (year.equity != null && year.equity > 0 && year.netIncome != null) items.push({ label: "ROE", value: pct(year.netIncome / year.equity) });
  if (year.pe != null) items.push({ label: "P/E", value: year.pe.toFixed(2) });
  if (year.dividendYield != null) items.push({ label: "Dividend yield", value: pct(year.dividendYield) });
  return items;
}

function BoardView({ board, payload, tab }: { board: FundamentalBoard; payload: FundamentalsPayload | null; tab: "snapshot" | "financials" | "ratios" }) {
  const facts = board.groups.flatMap((group) => group.items);
  const book = facts.find((item) => item.label === "Book Value / Share");
  const bookValue = book ? Number(book.value.replace(/[^0-9.]/g, "")) : NaN;
  const price = payload?.price ?? null;
  const pb = price != null && bookValue > 0 ? price / bookValue : null;
  const owner = payload ? ownerFinancials(payload) : null;
  const ratios = payload ? ownerRatios(payload) : [];
  if (tab === "snapshot") {
    return (
      <div className="grid gap-3">
        <section className="rounded-2xl border border-line bg-surface p-3.5 shadow-sm">
          <p className="text-xs font-semibold tracking-[0.14em] text-accent">{board.sector || "COMPANY"}</p>
          <h3 className="mt-1 text-xl font-semibold">{board.name || board.symbol}</h3>
          <dl className="mt-3 grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-bg px-3 py-2">
              <dt className="text-xs text-muted">Live price</dt>
              <dd className="font-mono text-sm font-medium">{price != null ? `Rs ${formatPx(price)}` : "—"}</dd>
            </div>
            <div className="rounded-xl bg-bg px-3 py-2">
              <dt className="text-xs text-muted">Book / share</dt>
              <dd className="font-mono text-sm font-medium">{book ? book.value : "—"}</dd>
            </div>
            <div className="rounded-xl bg-bg px-3 py-2">
              <dt className="text-xs text-muted">Price / book</dt>
              <dd className="font-mono text-sm font-medium">{pb != null ? pb.toFixed(2) : "—"}</dd>
            </div>
          </dl>
          <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {board.profile.map((item) => (
              <div key={item.label} className="min-w-0 rounded-xl bg-bg px-3 py-2">
                <dt className="text-xs text-muted">{item.label}</dt>
                <dd className="text-sm">{item.value}</dd>
              </div>
            ))}
            {board.equity.map((item) => (
              <div key={item.label} className="min-w-0 rounded-xl bg-bg px-3 py-2">
                <dt className="text-xs text-muted">{item.label.replace(" (000's)", "")}</dt>
                <dd className="font-mono text-sm">{equityText(item)}</dd>
              </div>
            ))}
          </dl>
        </section>
        {board.groups.map((group) => (
          <MetricGrid key={group.title} group={group} />
        ))}
      </div>
    );
  }
  if (tab === "financials") {
    return (
      <div className="grid gap-3">
        {owner ? <FinTableView table={owner} caption="Statement page, billions of rupees except EPS. The model uses these owner figures." /> : null}
        {board.financials.map((table) => (
          <FinTableView key={table.title || table.headers.join("-")} table={table} caption="PSX data portal. Often the parent company only. Thousands, except EPS." />
        ))}
        {board.annualEps.length > 0 ? (
          <section className="rounded-2xl border border-line bg-surface p-3.5 shadow-sm">
            <h3 className="text-sm font-semibold">Portal EPS</h3>
            <p className="text-xs text-muted">KHI Stocks. Parent file when it does not match the owner EPS.</p>
            <dl className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
              {board.annualEps.map((item) => (
                <div key={item.label} className="rounded-xl bg-bg px-2 py-2">
                  <dt className="text-xs text-muted">{item.label}</dt>
                  <dd className="font-mono text-sm font-medium">{item.value}</dd>
                </div>
              ))}
            </dl>
          </section>
        ) : null}
        {!owner && board.financials.length === 0 && board.annualEps.length === 0 ? <p className="text-sm text-muted">No statement table for this symbol.</p> : null}
      </div>
    );
  }
  return (
    <div className="grid gap-3">
      {ratios.length > 0 ? (
        <section className="rounded-2xl border border-line bg-surface p-3.5 shadow-sm">
          <h3 className="text-sm font-semibold">Owner ratios</h3>
          <p className="text-xs text-muted">From the statement page, latest year.</p>
          <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {ratios.map((item) => (
              <div key={item.label} className="rounded-xl bg-bg px-3 py-2">
                <dt className="text-xs text-muted">{item.label}</dt>
                <dd className="font-mono text-sm font-medium">{item.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {board.ratios ? <FinTableView table={board.ratios} caption="PSX data portal ratios." /> : ratios.length === 0 ? <p className="text-sm text-muted">No ratio table for this symbol.</p> : null}
    </div>
  );
}

export function FundamentalsPanel({ initialSymbol }: { initialSymbol: string }) {
  const [symbol, setSymbol] = useState(initialSymbol);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<FundamentalsPayload | null>(null);
  const [board, setBoard] = useState<FundamentalBoard | null>(null);
  const [tab, setTab] = useState<"snapshot" | "financials" | "ratios" | "model">("snapshot");
  const [directory, setDirectory] = useState<{ symbol: string; name: string }[]>([]);
  const [listOpen, setListOpen] = useState(false);

  useEffect(() => {
    void getUniverse()
      .then((universe) => setDirectory(universe.items.map((item) => ({ symbol: item.symbol, name: item.name }))))
      .catch(() => setDirectory([]));
  }, []);

  const query = symbol.trim().toUpperCase();
  const exact = directory.find((item) => item.symbol === query) ?? null;
  const matches = query.length === 0
    ? []
    : directory
        .filter((item) => item.symbol.startsWith(query) || item.name.toUpperCase().includes(query))
        .sort((a, b) => Number(b.symbol.startsWith(query)) - Number(a.symbol.startsWith(query)) || a.symbol.localeCompare(b.symbol))
        .slice(0, 8);

  const report = useMemo(() => {
    if (!payload) return null;
    return buildDcf(
      payload.pack,
      {
        price: payload.price,
        priceSource: payload.price != null ? "live" : "missing",
        policy: payload.rates.policy,
        policyAsOf: payload.rates.policyAsOf,
        yield10y: payload.rates.yield10y,
        yieldAsOf: payload.rates.yieldAsOf,
      },
      DEFAULT_ASSUMPTIONS,
    );
  }, [payload]);

  async function run(next: string) {
    const symbolNext = next.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(symbolNext)) {
      setError("Enter a symbol such as OGDC.");
      return;
    }
    setBusy(true);
    setError(null);
    const [boardResult, modelResult] = await Promise.allSettled([
      getFundamentalBoard({ data: { symbol: symbolNext } }),
      getFundamentals({ data: { symbol: symbolNext } }),
    ]);
    setBoard(boardResult.status === "fulfilled" ? boardResult.value : null);
    setPayload(modelResult.status === "fulfilled" ? modelResult.value : null);
    if (boardResult.status === "rejected" && modelResult.status === "rejected") {
      const reason = boardResult.reason;
      setError(reason instanceof Error ? reason.message : "Fundamentals did not load.");
    }
    setBusy(false);
  }

  useEffect(() => {
    if (initialSymbol) void run(initialSymbol);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-auto bg-bg px-3 py-3 sm:px-4">
      <div className="flex w-full max-w-none flex-col gap-3">
        <form
          className="relative z-20 flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void run(symbol);
          }}
        >
          <div className="relative min-w-0 flex-1">
            <input
              className="h-10 w-full rounded-xl border border-line bg-surface px-3 pr-28 text-sm font-semibold"
              value={symbol}
              aria-label="Fundamentals symbol"
              placeholder="Symbol"
              onChange={(event) => {
                setSymbol(event.target.value.toUpperCase());
                setListOpen(true);
              }}
              onFocus={() => setListOpen(true)}
              onBlur={() => window.setTimeout(() => setListOpen(false), 150)}
            />
            {exact ? <span className="pointer-events-none absolute top-1/2 right-2 max-w-24 -translate-y-1/2 truncate text-xs text-muted">{exact.name}</span> : null}
            {listOpen && matches.length > 0 ? (
              <ul className="absolute left-0 top-full z-20 mt-1 max-h-56 w-full overflow-auto rounded-xl border border-line bg-surface shadow-lg">
                {matches.map((item) => (
                  <li key={item.symbol}>
                    <button
                      type="button"
                      className="flex w-full items-baseline gap-2 px-3 py-2 text-left hover:bg-bg"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setSymbol(item.symbol);
                        setListOpen(false);
                        void run(item.symbol);
                      }}
                    >
                      <span className="font-semibold">{item.symbol}</span>
                      <span className="truncate text-xs text-muted">{item.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <button type="submit" className={gold} disabled={busy}>{busy ? "Reading…" : "Load"}</button>
          <button type="button" className={quiet} disabled={!report || report.perShare == null} onClick={() => report && downloadDcfJpeg(report)}>
            <Download className="size-3.5" aria-hidden="true" />
            JPEG
          </button>
        </form>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(
            [
              ["snapshot", "Snapshot"],
              ["financials", "Financials"],
              ["ratios", "Ratios"],
              ["model", "Model"],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" className={`h-10 rounded-xl text-sm font-semibold ${tab === id ? "btn-primary" : "btn-secondary"}`} aria-pressed={tab === id} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>
        {error ? <p className="text-sm text-down">{error}</p> : null}
        {tab !== "model" ? (
          board ? (
            <>
              <BoardView board={board} payload={payload} tab={tab} />
              <p className="rounded-xl border border-line bg-surface px-4 py-3 text-xs leading-5 text-muted">
                Live price from the PSX feed. Ratios, book value, PEG and dividends from Investify. Statements from the PSX portal and the statement page. Market cap is the portal figure, shown in rupees.
                {board.notes.length > 0 ? ` ${board.notes.join(" ")}` : ""}
              </p>
            </>
          ) : !busy && !error ? (
            <p className="text-sm text-muted">Type a symbol and load the company.</p>
          ) : null
        ) : report ? (
          <ReportSheet report={report} />
        ) : !busy ? (
          <p className="text-sm text-muted">Load a symbol to open the model.</p>
        ) : null}
      </div>
    </div>
  );
}
