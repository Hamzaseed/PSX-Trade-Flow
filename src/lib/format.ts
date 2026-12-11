export function formatPx(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatInt(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return Math.round(n).toLocaleString("en-PK");
}

/** Live share volume. 1,000,000 becomes 1 M. Smaller prints stay as a count. */
export function formatVol(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs < 1_000_000) return formatInt(n);
  const millions = n / 1_000_000;
  const body = millions.toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
  return `${body} M`;
}

export function formatR(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatPkr(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return `PKR ${Math.round(n).toLocaleString("en-PK")}`;
}
