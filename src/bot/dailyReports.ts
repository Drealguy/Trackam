import type { Telegram } from 'telegraf';
import type { ExpenseStore, ReportKind } from '../database/expenses.js';
import { getStartingBalances } from '../services/balances.js';
import { getInsights } from '../services/insights.js';
import { morningMessage, nightMessage } from '../services/messages.js';
import { lagosDay, lagosDayKey, lagosHour, lagosWeekday } from '../utils/dates.js';

const SUNDAY = 0;

// Nigerian time. A late message can still be sent until its end hour, but not after.
// A message with a weekday is only sent on that day.
const REPORTS: { kind: ReportKind; startHour: number; endHour: number; weekday?: number }[] = [
  { kind: 'morning', startHour: 7, endHour: 12 },
  { kind: 'weekly', startHour: 21, endHour: 23, weekday: SUNDAY },
  { kind: 'night', startHour: 23, endHour: 24 },
];

async function buildReport(
  store: ExpenseStore,
  userId: number,
  kind: ReportKind,
  now: Date,
): Promise<string> {
  // Monday to Sunday, compared with the week before.
  if (kind === 'weekly') return getInsights(store, userId, now, 7);

  const balances = await getStartingBalances(store, userId, now);
  if (kind === 'morning') return morningMessage(now, balances);

  const today = lagosDay(now);
  const [income, expenses, entries] = await Promise.all([
    store.totals(userId, today, 'income'),
    store.totals(userId, today, 'expense'),
    store.entries(userId, today),
  ]);
  return nightMessage(now, { income, expenses, entries }, balances);
}

/** Sends the morning, night or weekly message if it's due and hasn't been sent today. */
export async function sendDailyReports(
  telegram: Telegram,
  store: ExpenseStore,
  userIds: ReadonlySet<number>,
  now: Date,
): Promise<void> {
  const hour = lagosHour(now);
  const weekday = lagosWeekday(now);
  const report = REPORTS.find(
    (item) =>
      hour >= item.startHour &&
      hour < item.endHour &&
      (item.weekday === undefined || item.weekday === weekday),
  );
  if (!report) return;

  const day = lagosDayKey(now);
  for (const userId of userIds) {
    // Claiming it first stops two checks from sending the same message.
    if (!(await store.claimReport(userId, day, report.kind))) continue;
    try {
      await telegram.sendMessage(userId, await buildReport(store, userId, report.kind, now));
    } catch (error) {
      // Lets the next check try again.
      await store.releaseReport(userId, day, report.kind);
      throw error;
    }
  }
}
