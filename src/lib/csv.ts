import type { ScanRow } from "./scan.ts";
import { formatPx, formatR } from "./format.ts";

function cell(value: string | number | null | undefined): string {
  const text = value == null ? "" : String(value);
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function rowsToCsv(rows: ScanRow[]): string {
  const headers = [
    "Symbol",
    "Name",
    "Sector",
    "Close",
    "Bias",
    "Score",
    "Checklist score",
    "Impulse",
    "Weekly trend",
    "Entry",
    "SL",
    "TP1",
    "TP2",
    "TP3",
    "Next level",
    "R to level",
    "Setup",
    "Circuit risk",
  ];
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.symbol,
        row.name,
        row.sector,
        formatPx(row.close),
        row.bias,
        row.score,
        row.grade,
        row.impulse,
        row.weeklyTrend,
        formatPx(row.entry),
        formatPx(row.stop),
        formatPx(row.tp1),
        formatPx(row.tp2),
        formatPx(row.tp3),
        row.nextLevel == null ? "" : `${formatPx(row.nextLevel)} ${row.nextLevelLabel ?? ""}`.trim(),
        formatR(row.rToLevel),
        row.setup,
        row.circuitRisk ? "yes" : "",
      ]
        .map(cell)
        .join(","),
    );
  }
  return lines.join("\n");
}

export function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
