import { useEffect, useState } from "react";
import { getFipiLipi } from "@/lib/fipi.functions";
import { FLOW_HEADS, flowCells, formatFlowMn, type FipiBook, type FlowLine } from "@/lib/fipi";

function Cell({ n, strong }: { n: number; strong?: boolean }) {
  const text = formatFlowMn(n);
  const tone = text.startsWith("(") ? "text-down" : text === "0.00" ? "text-muted" : "text-up";
  return <td className={`border-b border-line px-1.5 py-1 text-right font-mono tabular-nums ${strong ? "font-semibold" : ""} ${tone}`}>{text}</td>;
}

function Line({ line, kind }: { line: FlowLine; kind?: "total" }) {
  const values = flowCells(line.usd);
  const bg = kind === "total" ? "bg-surface-2" : "bg-surface";
  return (
    <tr className={bg}>
      <th className={`sticky left-0 z-10 border-b border-line px-2 py-1 text-left font-medium whitespace-nowrap ${bg} ${kind === "total" ? "font-semibold text-accent" : "text-fg"}`}>{line.label}</th>
      {values.map((n, index) => (
        <Cell key={`${line.label}-${index}`} n={n} strong={kind === "total"} />
      ))}
    </tr>
  );
}

function Band({ label }: { label: string }) {
  return (
    <tr>
      <th colSpan={13} className="border-b border-line bg-bg px-2 py-1.5 text-left text-xs font-semibold tracking-wide text-accent">
        {label}
      </th>
    </tr>
  );
}

function paintJpeg(book: FipiBook) {
  const rows: { label: string; cells: string[] | null; kind: "total" | "section" | "body" }[] = [
    { label: "Net", cells: flowCells(book.net).map(formatFlowMn), kind: "total" },
  ];
  if (book.sectors.length > 0) {
    rows.push({ label: "Sector-wise flows", cells: null, kind: "section" });
    for (const line of book.sectors) rows.push({ label: line.label, cells: flowCells(line.usd).map(formatFlowMn), kind: "body" });
    rows.push({ label: "Equity total", cells: flowCells(book.net).map(formatFlowMn), kind: "total" });
  }
  if (book.cumulative.length > 0) {
    rows.push({ label: "Cumulative", cells: null, kind: "section" });
    for (const line of book.cumulative) rows.push({ label: line.label, cells: flowCells(line.usd).map(formatFlowMn), kind: "body" });
  }

  const labelW = 148;
  const colW = 72;
  const width = 36 + labelW + FLOW_HEADS.length * colW;
  const rowH = 26;
  const height = 92 + (2 + rows.length) * rowH + 36;
  const canvas = document.createElement("canvas");
  const scale = 2;
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(scale, scale);
  ctx.fillStyle = "#f4f7f8";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#0e7c86";
  ctx.font = "600 22px Segoe UI, Arial, sans-serif";
  ctx.fillText("Foreign & local portfolio investment", 18, 34);
  ctx.fillStyle = "#5b6f77";
  ctx.font = "13px Segoe UI, Arial, sans-serif";
  ctx.fillText(`${book.titleDate} · US$ million`, 18, 56);

  const tableTop = 74;
  const drawHead = (text: string, x: number, y: number, w: number, align: "left" | "right" | "center", color = "#5b6f77") => {
    ctx.fillStyle = color;
    ctx.font = "600 12px Segoe UI, Arial, sans-serif";
    ctx.textAlign = align;
    ctx.textBaseline = "middle";
    const tx = align === "right" ? x + w - 6 : align === "center" ? x + w / 2 : x + 8;
    ctx.fillText(text, tx, y + rowH / 2);
  };
  const strokeRow = (y: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.fillRect(18, y, width - 36, rowH);
    ctx.strokeStyle = "#e1e8eb";
    ctx.beginPath();
    ctx.moveTo(18, y + rowH);
    ctx.lineTo(width - 18, y + rowH);
    ctx.stroke();
  };

  let y = tableTop;
  strokeRow(y, "#eef3f4");
  drawHead("", 18, y, labelW, "left");
  drawHead("Foreign investors", 18 + labelW, y, colW * 4, "center", "#0e7c86");
  drawHead("Locals", 18 + labelW + colW * 4, y, colW * 8, "center", "#0e7c86");
  y += rowH;
  strokeRow(y, "#eef3f4");
  drawHead("US$ mn", 18, y, labelW, "left");
  FLOW_HEADS.forEach((head, index) => drawHead(head, 18 + labelW + index * colW, y, colW, "right"));
  y += rowH;

  for (const row of rows) {
    const fill = row.kind === "total" ? "#eef3f4" : row.kind === "section" ? "#f4f7f8" : "#ffffff";
    strokeRow(y, fill);
    ctx.fillStyle = row.kind === "body" ? "#12262d" : "#0e7c86";
    ctx.font = row.kind === "body" ? "12px Segoe UI, Arial, sans-serif" : "600 12px Segoe UI, Arial, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(row.label, 26, y + rowH / 2);
    if (row.cells) {
      row.cells.forEach((cell, index) => {
        ctx.fillStyle = cell.startsWith("(") ? "#c62f45" : cell === "0.00" ? "#5b6f77" : "#0d7a4b";
        ctx.font = row.kind === "total" ? "600 12px ui-monospace, monospace" : "12px ui-monospace, monospace";
        ctx.textAlign = "right";
        ctx.fillText(cell, 18 + labelW + (index + 1) * colW - 6, y + rowH / 2);
      });
    }
    y += rowH;
  }

  ctx.fillStyle = "#5b6f77";
  ctx.font = "12px Segoe UI, Arial, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(`Source: ${book.source}. Gross buy, gross sell and the debt market are not in this feed.`, 18, y + 22);

  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `fipi-lipi-${book.asOf || "latest"}.jpg`;
    link.click();
    URL.revokeObjectURL(url);
  }, "image/jpeg", 0.92);
}

export function FipiPanel() {
  const [book, setBook] = useState<FipiBook | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let stop = false;
    void getFipiLipi()
      .then((next) => {
        if (stop) return;
        setBook(next);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!stop) setError(err instanceof Error ? err.message : "FIPI data did not load.");
      })
      .finally(() => {
        if (!stop) setBusy(false);
      });
    return () => {
      stop = true;
    };
  }, []);

  return (
    <div className="min-h-0 flex-1 overflow-auto bg-bg px-3 py-3 text-fg sm:px-4">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-fg">Foreign & local portfolio investment</h2>
          <p className="text-sm text-muted">{book ? `${book.titleDate} · US$ million` : "Who bought and who sold, in US$ million."}</p>
        </div>
        <button type="button" className="btn-secondary inline-flex h-9 items-center rounded-md px-3 text-sm font-semibold" disabled={!book} onClick={() => book && paintJpeg(book)}>
          Save JPEG
        </button>
      </div>
      {busy && !book ? <p className="text-sm text-muted">Reading FIPI / LIPI…</p> : null}
      {error ? <p className="text-sm text-down">{error}</p> : null}
      {book ? (
        <>
          <p className="mb-2 text-xs text-muted sm:hidden">Swipe the sheet to see every column.</p>
          <div className="overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full min-w-[980px] border-collapse text-xs">
              <thead>
                <tr className="bg-surface-2 text-muted">
                  <th className="sticky left-0 z-10 border-b border-line bg-surface-2 px-2 py-1.5" />
                  <th colSpan={4} className="border-b border-line px-2 py-1.5 text-center font-semibold text-accent">
                    Foreign investors
                  </th>
                  <th colSpan={8} className="border-b border-line px-2 py-1.5 text-center font-semibold text-accent">
                    Locals
                  </th>
                </tr>
                <tr className="bg-surface-2">
                  <th className="sticky left-0 z-10 border-b border-line bg-surface-2 px-2 py-1.5 text-left text-muted">US$ mn</th>
                  {FLOW_HEADS.map((head) => (
                    <th key={head} className="border-b border-line px-1.5 py-1.5 text-right font-semibold whitespace-nowrap text-muted">
                      {head}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <Line line={{ label: "Net", usd: book.net }} kind="total" />
                {book.sectors.length > 0 ? (
                  <>
                    <Band label="Sector-wise flows" />
                    {book.sectors.map((line) => (
                      <Line key={line.label} line={line} />
                    ))}
                    <Line line={{ label: "Equity total", usd: book.net }} kind="total" />
                  </>
                ) : null}
                {book.cumulative.length > 0 ? (
                  <>
                    <Band label="Cumulative" />
                    {book.cumulative.map((line) => (
                      <Line key={line.label} line={line} />
                    ))}
                  </>
                ) : null}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs leading-5 text-muted">
            Source: {book.source}. A figure in brackets is a net sell. Gross buy, gross sell and the debt market are not in this feed.
          </p>
        </>
      ) : null}
    </div>
  );
}
