/**
 * Security-wise circuit width, in rupees.
 * PSX schedule, Regular / Futures / SIFC: the band is the percent or Re 1, whichever is higher.
 *
 * 2020 ramp (PSX notice, effective dates): 5% before 20 Jan 2020, then +0.5 point
 * on 20 Jan, 4 Feb, 19 Feb, 5 Mar, and 7.5% from 20 Mar 2020.
 * 2024 ramp (PSX/N-477, 20 May 2024): +0.5 point on 27 May, 10 Jun, 24 Jun, 8 Jul,
 * and 10% from 22 Jul 2024.
 */
const STEPS: { from: string; pct: number }[] = [
  { from: "0000-01-01", pct: 0.05 },
  { from: "2020-01-20", pct: 0.055 },
  { from: "2020-02-04", pct: 0.06 },
  { from: "2020-02-19", pct: 0.065 },
  { from: "2020-03-05", pct: 0.07 },
  { from: "2020-03-20", pct: 0.075 },
  { from: "2024-05-27", pct: 0.08 },
  { from: "2024-06-10", pct: 0.085 },
  { from: "2024-06-24", pct: 0.09 },
  { from: "2024-07-08", pct: 0.095 },
  { from: "2024-07-22", pct: 0.1 },
];

/** Fraction, not percent. `date` is YYYY-MM-DD. */
export function circuitPct(date: string): number {
  let pct = STEPS[0]?.pct ?? 0.05;
  for (const step of STEPS) {
    if (date >= step.from) pct = step.pct;
    else break;
  }
  return pct;
}

/** Rupee width of the ordinary circuit on `date` off `prevClose`. */
export function circuitFor(date: string, prevClose: number): number {
  const width = (prevClose > 0 ? prevClose : 0) * circuitPct(date);
  return Math.max(width, 1);
}

export function circuitPctLabel(date: string): string {
  const points = circuitPct(date) * 100;
  return Number.isInteger(points) ? `${points}%` : `${points.toFixed(1)}%`;
}

/**
 * Regular-market tick. PSX Rulebook chapter 8.4: one paisa for every KATS order,
 * unless a specific market says otherwise. The price is unused; the signature
 * stays so Elder and the scanner can share one helper.
 */
export function tick(_price: number): number {
  return 0.01;
}
