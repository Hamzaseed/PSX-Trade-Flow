import { bn, pct, rs, type DcfReport } from "./dcf.ts";

const NAVY = "#0c2340";
const INK = "#1c2836";
const MUTED = "#5d6d80";
const TEAL = "#148f78";
const BLUE = "#8fb8dc";
const ORANGE = "#e07a3d";
const PURPLE = "#5c4d9a";
const RED = "#d24b4b";
const font = '"IBM Plex Sans", ui-sans-serif, sans-serif';

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width > max && line) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function heatFill(perShare: number | null, price: number | null): string {
  if (perShare == null || price == null || price <= 0) return "#eef2f6";
  const gap = perShare / price - 1;
  if (gap >= 0.15) return "#a5d6a7";
  if (gap >= 0) return "#c8e6c9";
  if (gap >= -0.1) return "#ffe082";
  if (gap >= -0.2) return "#ffcc80";
  return "#ef9a9a";
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function shortYear(label: string): string {
  const match = /FY\d{2}(\d{2})/.exec(label);
  return match ? `FY${match[1]}` : label;
}

function heatGrid(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  corner: string,
  colHeads: string[],
  rowHeads: string[],
  cells: { perShare: number | null }[][],
  price: number | null,
) {
  const rowH = 30;
  const colW = 92;
  ctx.font = `600 12px ${font}`;
  ctx.fillStyle = PURPLE;
  ctx.textAlign = "left";
  ctx.fillText(corner, x, y + 16);
  ctx.textAlign = "center";
  colHeads.forEach((head, c) => {
    ctx.fillStyle = PURPLE;
    ctx.fillText(head, x + 108 + c * colW + 36, y + 16);
  });
  cells.forEach((row, r) => {
    const ry = y + 26 + r * rowH;
    ctx.textAlign = "left";
    ctx.fillStyle = INK;
    ctx.font = `500 12px ${font}`;
    ctx.fillText(rowHeads[r] ?? "", x, ry + 18);
    row.forEach((cell, c) => {
      const cx = x + 96 + c * colW;
      ctx.fillStyle = heatFill(cell.perShare, price);
      ctx.fillRect(cx, ry, 78, 24);
      if (r === 2 && c === 2) {
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        ctx.strokeRect(cx + 1, ry + 1, 76, 22);
        ctx.lineWidth = 1;
      }
      ctx.fillStyle = INK;
      ctx.textAlign = "center";
      ctx.font = `500 12px ${font}`;
      ctx.fillText(cell.perShare == null ? "—" : String(Math.round(cell.perShare)), cx + 39, ry + 16);
    });
  });
  ctx.textAlign = "left";
}

function card(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, fill: string, label: string, value: string) {
  ctx.fillStyle = fill;
  roundRect(ctx, x, y, w, h, 8);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = `500 13px ${font}`;
  ctx.textAlign = "center";
  ctx.fillText(label, x + w / 2, y + 28);
  ctx.font = `600 28px ${font}`;
  ctx.fillText(value, x + w / 2, y + 64);
  ctx.textAlign = "left";
}

function bars(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  items: { label: string; value: number; fill: string }[],
) {
  const max = Math.max(...items.map((item) => item.value), 1);
  const padB = 22;
  const padT = 16;
  const inner = h - padB - padT;
  const gap = 8;
  const bw = items.length ? (w - gap * (items.length - 1)) / items.length : 0;
  ctx.strokeStyle = "#e3eaf1";
  ctx.beginPath();
  ctx.moveTo(x, y + padT + inner);
  ctx.lineTo(x + w, y + padT + inner);
  ctx.stroke();
  items.forEach((item, i) => {
    const bh = (item.value / max) * inner;
    const bx = x + i * (bw + gap);
    const by = y + padT + inner - bh;
    ctx.fillStyle = item.fill;
    ctx.fillRect(bx, by, bw, Math.max(bh, 0));
    ctx.fillStyle = INK;
    ctx.font = `500 11px ${font}`;
    ctx.textAlign = "center";
    ctx.fillText(bn(item.value, 1), bx + bw / 2, by - 4);
    ctx.fillStyle = MUTED;
    ctx.fillText(item.label, bx + bw / 2, y + h - 4);
  });
  ctx.textAlign = "left";
}

function bridge(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, report: DcfReport) {
  const pv = report.pvExplicit ?? 0;
  const term = report.pvTerminal ?? 0;
  const ev = report.ev ?? 0;
  const debt = report.debt ?? 0;
  const cash = report.cash ?? 0;
  const minority = report.minority ?? 0;
  const equity = report.equityValue ?? 0;
  const steps = [
    { label: "PV FCFF", start: 0, end: pv, tag: `+${bn(pv, 0)}`, fill: TEAL },
    { label: "PV term.", start: pv, end: pv + term, tag: `+${bn(term, 0)}`, fill: "#163a63" },
    { label: "Enterprise", start: 0, end: ev, tag: bn(ev, 0), fill: "#163a63" },
    { label: "Less debt", start: ev - debt, end: ev, tag: `−${bn(debt, 0)}`, fill: RED },
    { label: "Plus cash", start: ev - debt, end: ev - debt + cash, tag: `+${bn(cash, 0)}`, fill: "#e0a23a" },
    { label: "Minority", start: ev - debt + cash - minority, end: ev - debt + cash, tag: `−${bn(minority, 0)}`, fill: "#c47b2b" },
    { label: "Equity", start: 0, end: equity, tag: bn(equity, 0), fill: PURPLE },
  ];
  const hi = Math.max(ev, equity, pv + term, 1);
  const lo = Math.min(0, equity, ev - debt);
  const span = hi - lo || 1;
  const padB = 22;
  const padT = 16;
  const inner = h - padB - padT;
  const gap = 8;
  const bw = (w - gap * (steps.length - 1)) / steps.length;
  const yOf = (value: number) => y + padT + ((hi - value) / span) * inner;
  ctx.strokeStyle = "#d3dde8";
  ctx.beginPath();
  ctx.moveTo(x, yOf(0));
  ctx.lineTo(x + w, yOf(0));
  ctx.stroke();
  steps.forEach((step, i) => {
    const bx = x + i * (bw + gap);
    const top = yOf(Math.max(step.start, step.end));
    const bar = Math.max(2, Math.abs(yOf(step.start) - yOf(step.end)));
    ctx.fillStyle = step.fill;
    ctx.fillRect(bx, top, bw, bar);
    ctx.fillStyle = INK;
    ctx.font = `500 11px ${font}`;
    ctx.textAlign = "center";
    ctx.fillText(step.tag, bx + bw / 2, top - 4);
    ctx.fillStyle = MUTED;
    ctx.fillText(step.label, bx + bw / 2, y + h - 4);
  });
  ctx.textAlign = "left";
}

/** One English page in the valuation-poster layout. Roman Urdu stays in the app. */
export function drawDcfJpeg(report: DcfReport): HTMLCanvasElement {
  const width = 1600;
  const height = 1680;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  if (report.blocked || report.perShare == null) {
    ctx.fillStyle = NAVY;
    ctx.fillRect(0, 0, width, 120);
    ctx.fillStyle = "#ffffff";
    ctx.font = `600 28px ${font}`;
    ctx.fillText(`${report.symbol} — no FCFF value`, 36, 70);
    ctx.fillStyle = INK;
    ctx.font = `400 18px ${font}`;
    wrap(ctx, report.blocked?.reason ?? "This model was not run.", 1500).forEach((line, i) => ctx.fillText(line, 36, 180 + i * 28));
    return canvas;
  }

  if (report.method === "equity") {
    ctx.fillStyle = NAVY;
    ctx.fillRect(0, 0, width, 118);
    ctx.fillStyle = "#ffffff";
    ctx.font = `600 30px ${font}`;
    ctx.fillText(`${report.symbol} — Residual income`, 32, 48);
    ctx.font = `400 14px ${font}`;
    ctx.fillStyle = "#d5deea";
    ctx.fillText(`${report.industry || "Financial"}  |  ${report.yearsLabel}  |  Price Rs ${rs(report.price)}`, 32, 84);
    ctx.fillStyle = INK;
    ctx.font = `400 16px ${font}`;
    let y = 160;
    for (const line of report.formulaLines) {
      wrap(ctx, line, 1500).forEach((part) => {
        ctx.fillText(part, 36, y);
        y += 26;
      });
    }
    y += 16;
    report.means.forEach((line, index) => {
      wrap(ctx, `${index + 1}. ${line}`, 1500).forEach((part) => {
        ctx.fillText(part, 36, y);
        y += 26;
      });
      y += 8;
    });
    return canvas;
  }

  ctx.fillStyle = NAVY;
  ctx.fillRect(0, 0, width, 118);
  ctx.fillStyle = "#ffffff";
  ctx.font = `600 30px ${font}`;
  const title = `${report.name || report.symbol} (PSX: ${report.symbol}) — DCF & Enterprise Value`;
  ctx.fillText(title.length > 78 ? `${report.symbol} — DCF & Enterprise Value` : title, 32, 48);
  ctx.font = `400 14px ${font}`;
  ctx.fillStyle = "#d5deea";
  ctx.fillText(
    `One-page valuation  |  Reported ${report.yearsLabel}  |  ${report.priceSource === "live" ? "Live price" : "Price"} Rs ${rs(report.price)}  |  PKR bn unless stated`,
    32,
    78,
  );
  ctx.fillStyle = "#9fb4cc";
  ctx.font = `400 13px ${font}`;
  const context = report.mna
    ? "Context: the latest year looks like an acquisition or a fuller consolidation. That growth is not treated as organic."
    : `Context: only ${report.yearsLabel} are on the source. Later years and the discount inputs are assumptions, not company guidance.`;
  ctx.fillText(context, 32, 102);

  const cards = [
    { label: "Market price", value: report.price == null ? "—" : `Rs ${rs(report.price)}`, fill: "#3d7eae" },
    { label: "DCF fair value", value: `Rs ${rs(report.perShare)}`, fill: "#14967a" },
    { label: "Upside / (downside)", value: report.upside == null ? "—" : `${report.upside >= 0 ? "+" : ""}${pct(report.upside, 0)}`, fill: ORANGE },
    { label: "DCF Enterprise Value", value: `${bn(report.ev, 0)} bn`, fill: "#1a3d6e" },
    { label: "Market Enterprise Value", value: `${bn(report.marketEv, 0)} bn`, fill: PURPLE },
  ];
  const gap = 12;
  const cardW = (width - 64 - gap * 4) / 5;
  cards.forEach((item, i) => card(ctx, 32 + i * (cardW + gap), 136, cardW, 88, item.fill, item.label, item.value));

  ctx.fillStyle = "#163a63";
  ctx.font = `600 16px ${font}`;
  ctx.fillText("Free cash flow: reported vs projection", 32, 256);
  ctx.fillText("Bridge: Enterprise Value → Equity Value", 832, 256);
  bars(
    ctx,
    32,
    268,
    760,
    200,
    report.columns
      .filter((column) => column.fcff != null)
      .map((column) => ({ label: shortYear(column.label), value: column.fcff ?? 0, fill: column.actual ? BLUE : TEAL })),
  );
  bridge(ctx, 832, 268, 736, 200, report);

  const forecast = report.columns.filter((column) => !column.actual);
  const tableX = 32;
  const tableY = 488;
  const labelW = 230;
  const colW = forecast.length ? (width - 64 - labelW) / forecast.length : 0;
  ctx.fillStyle = "#12315a";
  ctx.fillRect(tableX, tableY, width - 64, 28);
  ctx.fillStyle = "#ffffff";
  ctx.font = `600 13px ${font}`;
  ctx.fillText("PKR bn", tableX + 10, tableY + 19);
  ctx.textAlign = "right";
  forecast.forEach((column, i) => ctx.fillText(shortYear(column.label), tableX + labelW + colW * (i + 1) - 10, tableY + 19));
  ctx.textAlign = "left";

  const rows: { label: string; cells: string[]; strong?: boolean }[] = [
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
    {
      label: `Discount factor @${pct(report.wacc, 1)}`,
      cells: forecast.map((_, index) => (report.wacc == null ? "—" : (1 / (1 + report.wacc) ** (index + 1)).toFixed(3))),
    },
    { label: "PV of FCFF", cells: forecast.map((column) => bn(column.pv, 1)) },
  ];
  rows.forEach((row, r) => {
    const y = tableY + 28 + r * 26;
    if (row.strong) {
      ctx.fillStyle = "#f3f7fb";
      ctx.fillRect(tableX, y, width - 64, 26);
    }
    ctx.fillStyle = INK;
    ctx.font = `${row.strong ? 600 : 500} 13px ${font}`;
    ctx.fillText(row.label, tableX + 10, y + 17);
    ctx.textAlign = "right";
    row.cells.forEach((cell, i) => ctx.fillText(cell, tableX + labelW + colW * (i + 1) - 10, y + 17));
    ctx.textAlign = "left";
  });

  const boxY = 760;
  ctx.fillStyle = TEAL;
  roundRect(ctx, 32, boxY, 740, 300, 8);
  ctx.fill();
  ctx.fillStyle = "#f4fbf8";
  ctx.fillRect(32, boxY + 36, 740, 264);
  ctx.fillStyle = "#ffffff";
  ctx.font = `600 16px ${font}`;
  ctx.fillText("Formulas & key numbers", 48, boxY + 24);
  ctx.fillStyle = INK;
  ctx.font = `400 12px ${font}`;
  let fy = boxY + 56;
  report.formulaLines.forEach((line) => {
    wrap(ctx, line, 700).forEach((part) => {
      if (fy < boxY + 292) ctx.fillText(part, 48, fy);
      fy += 15;
    });
    fy += 3;
  });

  ctx.fillStyle = PURPLE;
  roundRect(ctx, 792, boxY, 776, 36, 8);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = `600 16px ${font}`;
  ctx.fillText("Sensitivity: fair value per share (Rs)", 808, boxY + 24);
  heatGrid(
    ctx,
    808,
    boxY + 48,
    "WACC \\ g",
    report.sensitivity[0]?.map((cell) => pct(cell.g, 1)) ?? [],
    report.sensitivity.map((row) => pct(row[0]?.wacc, 1)),
    report.sensitivity,
    report.price,
  );
  ctx.fillStyle = MUTED;
  ctx.font = `400 12px ${font}`;
  const tvLine =
    report.terminalShare != null && report.terminalShare > 0.6
      ? `Terminal value is ${pct(report.terminalShare, 0)} of EV. Debt is large next to the market cap, so a small change in EV moves the per-share value.`
      : "Green = above price. Yellow = within 10% below. Red = more than 10% below.";
  ctx.fillText(tvLine, 808, boxY + 250);

  ctx.fillStyle = "#163a63";
  ctx.font = `600 16px ${font}`;
  ctx.fillText("Revenue, EBITDA & margin", 32, 1096);
  const combo = report.columns.map((column) => ({
    label: shortYear(column.label),
    revenue: column.revenue ?? 0,
    ebitda: column.ebitda ?? 0,
  }));
  const maxRev = Math.max(...combo.map((item) => Math.max(item.revenue, item.ebitda)), 1);
  const chartX = 32;
  const chartY = 1112;
  const chartW = 740;
  const slot = combo.length ? chartW / combo.length : 0;
  combo.forEach((item, i) => {
    const baseY = chartY + 210;
    const rh = (item.revenue / maxRev) * 180;
    const eh = (item.ebitda / maxRev) * 180;
    ctx.fillStyle = BLUE;
    ctx.fillRect(chartX + i * slot + 28, baseY - rh, 18, rh);
    ctx.fillStyle = ORANGE;
    ctx.fillRect(chartX + i * slot + 50, baseY - eh, 18, eh);
    ctx.fillStyle = MUTED;
    ctx.font = `500 12px ${font}`;
    ctx.textAlign = "center";
    ctx.fillText(item.label, chartX + i * slot + slot / 2, chartY + 230);
  });
  ctx.textAlign = "left";

  ctx.strokeStyle = ORANGE;
  ctx.lineWidth = 3;
  ctx.strokeRect(800, 1088, 768, 420);
  ctx.lineWidth = 1;
  ctx.fillStyle = "#c45b24";
  ctx.font = `600 16px ${font}`;
  ctx.fillText("What this means for you", 820, 1120);
  ctx.fillStyle = INK;
  ctx.font = `400 14px ${font}`;
  let my = 1150;
  report.means.slice(0, 4).forEach((line, i) => {
    wrap(ctx, `${i + 1}. ${line}`, 720).forEach((part) => {
      if (my < 1488) ctx.fillText(part, 820, my);
      my += 20;
    });
    my += 8;
  });

  ctx.fillStyle = MUTED;
  ctx.font = `400 12px ${font}`;
  const foot = wrap(
    ctx,
    `Sources: published annual figures for ${report.symbol} (${report.yearsLabel}), ${report.priceSource === "live" ? "live share price" : "price as noted"}, 10-year PIB yield ${pct(report.rf)} ${report.rfAsOf}. Beta, equity premium, forward growth and flat margins are assumptions. Peer multiples are not invented. Analysis only, not financial advice.`,
    1536,
  );
  foot.forEach((line, i) => ctx.fillText(line, 32, 1560 + i * 16));
  return canvas;
}

export function downloadDcfJpeg(report: DcfReport) {
  const canvas = drawDcfJpeg(report);
  const link = document.createElement("a");
  link.href = canvas.toDataURL("image/jpeg", 0.92);
  link.download = `${report.symbol}-fcff-dcf.jpg`;
  link.click();
}
