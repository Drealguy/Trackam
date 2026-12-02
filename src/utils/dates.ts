// Nigeria is always UTC+1, with no daylight saving time.
const LAGOS_OFFSET_MS = 60 * 60 * 1000;

export interface DateRange {
  start: Date;
  /** Not included in the range. */
  end: Date;
}

function lagosMidnight(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month, day) - LAGOS_OFFSET_MS);
}

export function lagosDay(at: Date): DateRange {
  const local = new Date(at.getTime() + LAGOS_OFFSET_MS);
  const [year, month, day] = [local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()];
  return { start: lagosMidnight(year, month, day), end: lagosMidnight(year, month, day + 1) };
}

export function lagosMonth(at: Date): DateRange {
  const local = new Date(at.getTime() + LAGOS_OFFSET_MS);
  const [year, month] = [local.getUTCFullYear(), local.getUTCMonth()];
  return { start: lagosMidnight(year, month, 1), end: lagosMidnight(year, month + 1, 1) };
}

/** The date in Nigeria, such as 2026-12-01. */
export function lagosDayKey(at: Date): string {
  return new Date(at.getTime() + LAGOS_OFFSET_MS).toISOString().slice(0, 10);
}

/** The hour in Nigeria, from 0 to 23. */
export function lagosHour(at: Date): number {
  return new Date(at.getTime() + LAGOS_OFFSET_MS).getUTCHours();
}

/** The day of the week in Nigeria, from 0 (Sunday) to 6 (Saturday). */
export function lagosWeekday(at: Date): number {
  return new Date(at.getTime() + LAGOS_OFFSET_MS).getUTCDay();
}

/** The first day of the month in Nigeria, such as 2026-12-01. */
export function lagosMonthKey(at: Date): string {
  const local = new Date(at.getTime() + LAGOS_OFFSET_MS);
  return `${local.toISOString().slice(0, 7)}-01`;
}

export function formatLagosMonth(at: Date): string {
  return at.toLocaleDateString('en-GB', {
    timeZone: 'Africa/Lagos',
    month: 'long',
    year: 'numeric',
  });
}

export function formatLagosDate(at: Date): string {
  return at.toLocaleDateString('en-GB', {
    timeZone: 'Africa/Lagos',
    day: 'numeric',
    month: 'short',
  });
}

export function formatLagosDateTime(at: Date): string {
  return at.toLocaleString('en-GB', {
    timeZone: 'Africa/Lagos',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}
