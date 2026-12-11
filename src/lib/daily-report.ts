import { z } from "zod";

const httpUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => value.startsWith("https://") || value.startsWith("http://"), "must start with http:// or https://");

const sourceSchema = z.object({
  name: z.string().trim().min(1).max(200),
  url: httpUrl,
});

const setupSchema = z.object({
  symbol: z.string().trim().min(1).max(20),
  summary: z.string().trim().min(1).max(2000),
  entry: z.string().trim().max(80).optional(),
  stop_loss: z.string().trim().max(80).optional(),
  targets: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
  sources: z.array(sourceSchema).max(20).optional(),
  agreement: z.number().int().min(0).max(99).optional(),
});

const levelLabel = z.string().trim().min(1).max(80);

export const reportSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD"),
  title: z.string().trim().min(1).max(200),
  kse100_view: z.string().trim().max(500).optional(),
  kse100_supports: z.array(levelLabel).max(16).optional(),
  kse100_resistances: z.array(levelLabel).max(16).optional(),
  setups: z.array(setupSchema).max(80),
  broker_picks: z.string().trim().max(4000).optional(),
  coverage_notes: z.string().trim().max(4000).optional(),
  disclaimer: z.string().trim().min(1).max(2000),
  html: z.string().max(100_000).optional(),
});

export type DailyReport = z.infer<typeof reportSchema>;
export type ReportListItem = { date: string; title: string };

export type ReportView = DailyReport & { updatedAt: string };

function realDate(ymd: string): boolean {
  const [year, month, day] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function bearerToken(header: string | null | undefined): string {
  let value = (header ?? "").trim();
  if (/^bearer\s+/i.test(value)) value = value.replace(/^bearer\s+/i, "").trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

export function parseReport(body: unknown): { ok: true; report: DailyReport } | { ok: false; error: string } {
  const parsed = reportSchema.safeParse(body);
  if (!parsed.success) {
    const error = parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ");
    return { ok: false, error };
  }
  if (!realDate(parsed.data.date)) return { ok: false, error: "date: must be a real calendar date" };
  return { ok: true, report: parsed.data };
}
