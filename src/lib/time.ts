/** Asia/Karachi session clock. Monday to Thursday the close is confirmed at 17:00. Friday's second session ends at 16:30, so that close waits until 17:30. */

export function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function weekdayIndex(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Friday of the Mon–Fri week that contains this civil date. */
export function weekFriday(ymd: string): string {
  const dow = weekdayIndex(ymd);
  const add = (5 - dow + 7) % 7;
  return addDays(ymd, add);
}

export function karachiStamp(now = new Date()): { ymd: string; hour: number } {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  return {
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
  };
}

/**
 * True once today's close is final enough to score.
 * Monday to Thursday: 17:00. Friday: 17:30, after the 16:30 second session and the 16:50 post-close.
 */
export function closeReady(now = new Date()): boolean {
  const clock = karachiClock(now);
  const friday = weekdayIndex(clock.ymd) === 5;
  if (friday) return clock.hour > 17 || (clock.hour === 17 && clock.minute >= 30);
  return clock.hour >= 17;
}

/**
 * Latest session whose daily close is confirmed.
 * Before the close clock, today's bar is dropped. Weekends roll back to Friday.
 */
export function confirmedSessionDate(now = new Date()): string {
  const clock = karachiClock(now);
  let ymd = clock.ymd;
  if (!closeReady(now)) ymd = addDays(ymd, -1);
  while (weekdayIndex(ymd) === 0 || weekdayIndex(ymd) === 6) ymd = addDays(ymd, -1);
  return ymd;
}

export function karachiClock(now = new Date()): { ymd: string; hour: number; minute: number } {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  return {
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

/** Continuous session, 09:15–15:30 Asia/Karachi, Monday to Friday. */
export function marketSessionOpen(now = new Date()): boolean {
  const clock = karachiClock(now);
  const dow = weekdayIndex(clock.ymd);
  if (dow === 0 || dow === 6) return false;
  const minute = clock.hour * 60 + clock.minute;
  return minute >= 9 * 60 + 15 && minute < 15 * 60 + 30;
}

/**
 * The one daily rescan window opens when the close is confirmed and stays the same date
 * until the next calendar day's close clock. Off during the live session.
 */
export function scanWindowDate(now = new Date()): string {
  const clock = karachiClock(now);
  return closeReady(now) ? clock.ymd : addDays(clock.ymd, -1);
}

export function autoScanDue(now = new Date()): boolean {
  if (marketSessionOpen(now)) return false;
  return closeReady(now);
}

/**
 * The 17:00 window stays open until the next day's 17:00.
 * A missed scan still runs the next time the app opens, even the next morning.
 */
export function scanCatchupDue(savedWindow: string, now = new Date()): boolean {
  return savedWindow !== scanWindowDate(now);
}

export function formatSession(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(dt);
}

export function ymdFromUnix(sec: number): string {
  return karachiStamp(new Date(sec * 1000)).ymd;
}
