import { addDays, karachiClock } from "./time.ts";
import { timingSafeEqual } from "node:crypto";
import { getSql, type Sql } from "@/lib/db";
import { parseReport, bearerToken, type DailyReport, type ReportListItem, type ReportView } from "@/lib/daily-report";

/** Today plus the previous 9 Karachi dates. Anything older is deleted. */
const KEEP_DAYS = 10;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

const REPORT_KEY = "znAnO4dXrYvF0KkcpM3DgFYRNr-m0ecy";

function configuredKeys(): string[] {
  const fromEnv = process.env.REPORT_API_KEY?.trim() ?? "";
  return fromEnv && fromEnv !== REPORT_KEY ? [REPORT_KEY, fromEnv] : [REPORT_KEY];
}

function presentedKey(request: Request): string {
  const authorization = bearerToken(request.headers.get("authorization"));
  if (authorization) return authorization;
  return bearerToken(request.headers.get("x-report-key"));
}

function authorized(request: Request): boolean {
  const token = presentedKey(request);
  if (!token) return false;
  return configuredKeys().some((key) => sameSecret(token, key));
}

function sameSecret(token: string, key: string): boolean {
  const left = Buffer.from(token);
  const right = Buffer.from(key);
  if (left.length !== right.length) {
    timingSafeEqual(right, right);
    return false;
  }
  return timingSafeEqual(left, right);
}

function asReport(value: unknown): DailyReport | null {
  const parsed = parseReport(value);
  return parsed.ok ? parsed.report : null;
}

function payloadOf(value: unknown): unknown {
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value;
}

function stamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return new Date().toISOString();
}

function viewOf(row: { report_date: string; payload: unknown; updated_at: unknown }): ReportView | null {
  const report = asReport(payloadOf(row.payload));
  if (!report) return null;
  return { ...report, date: row.report_date || report.date, updatedAt: stamp(row.updated_at) };
}

function reportCutoff(): string {
  return addDays(karachiClock().ymd, -(KEEP_DAYS - 1));
}

async function dropOldReports(sql: Sql): Promise<void> {
  await sql.query(
    `delete from daily_reports
     where report_date < ((now() at time zone 'Asia/Karachi')::date - ($1::int - 1))`,
    [KEEP_DAYS],
  );
}

export async function postDailyReport(request: Request): Promise<Response> {
  if (!authorized(request)) return json({ error: "Unauthorized" }, 401);
  let raw = "";
  try {
    raw = await request.text();
  } catch {
    return json({ error: "Could not read the body" }, 400);
  }
  if (raw.length > 400_000) return json({ error: "Body is too large" }, 400);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Body must be JSON" }, 400);
  }
  const parsed = parseReport(body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);

  const sql = await getSql();
  await sql.query(
    `insert into daily_reports (report_date, title, payload, updated_at)
     values ($1, $2, $3::jsonb, now())
     on conflict (report_date) do update
       set title = excluded.title,
           payload = excluded.payload,
           updated_at = now()`,
    [parsed.report.date, parsed.report.title, JSON.stringify(parsed.report)],
  );
  await dropOldReports(sql);
  return json({ ok: true, date: parsed.report.date });
}

export async function getDailyReport(date: string): Promise<Response> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: "date must be YYYY-MM-DD" }, 400);
  const sql = await getSql();
  await dropOldReports(sql);
  if (date < reportCutoff()) return json({ error: "No report for that date" }, 404);
  const rows = await sql.query<{ report_date: string; payload: unknown; updated_at: unknown }>(
    `select report_date::text as report_date, payload, updated_at
     from daily_reports where report_date = $1`,
    [date],
  );
  const view = rows[0] ? viewOf(rows[0]) : null;
  if (!view) return json({ error: "No report for that date" }, 404);
  return json(view);
}

export async function getLatestDailyReport(): Promise<Response> {
  const sql = await getSql();
  await dropOldReports(sql);
  const rows = await sql.query<{ report_date: string; payload: unknown; updated_at: unknown }>(
    `select report_date::text as report_date, payload, updated_at
     from daily_reports
     where report_date >= ((now() at time zone 'Asia/Karachi')::date - ($1::int - 1))
     order by report_date desc limit 1`,
    [KEEP_DAYS],
  );
  const view = rows[0] ? viewOf(rows[0]) : null;
  if (!view) return json({ error: "No report yet" }, 404);
  return json(view);
}

export async function listDailyReports(): Promise<Response> {
  const sql = await getSql();
  await dropOldReports(sql);
  const rows = await sql.query<ReportListItem>(
    `select report_date::text as date, title
     from daily_reports
     where report_date >= ((now() at time zone 'Asia/Karachi')::date - ($1::int - 1))
     order by report_date desc
     limit $1`,
    [KEEP_DAYS],
  );
  return json(rows);
}
