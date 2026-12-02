import type { Expense, ExpenseStore } from '../database/expenses.js';
import {
  formatLagosDate,
  formatLagosDateTime,
  lagosDay,
  lagosHour,
  lagosWeekday,
  type DateRange,
} from '../utils/dates.js';
import { CURRENCIES, formatMoney, type Currency } from '../utils/money.js';

const DAY_MS = 24 * 60 * 60 * 1000;
// Keeps replies within Telegram's 4,096-character limit.
const MAX_MESSAGE_LENGTH = 4000;
const MAX_NAME_LENGTH = 40;
// Tried in order until the message fits. The last one always fits.
const LIMITS = [
  { categories: 30, bigSpends: 20 },
  { categories: 12, bigSpends: 8 },
  { categories: 5, bigSpends: 3 },
] as const;
type Limits = (typeof LIMITS)[number];

/** Spends of at least this much are listed one by one: ₦15,000 and $20. */
export const BIG_SPEND_MINOR: Record<Currency, number> = { NGN: 1_500_000, USD: 2_000 };

// Hours in Nigeria. Late night runs past midnight, so its end is after 24.
const TIMES_OF_DAY = [
  { name: 'Morning', hours: '5 AM–12 PM', phrase: 'in the morning', from: 5, to: 12 },
  { name: 'Afternoon', hours: '12–5 PM', phrase: 'in the afternoon', from: 12, to: 17 },
  { name: 'Evening', hours: '5–9 PM', phrase: 'in the evening', from: 17, to: 21 },
  { name: 'Late night', hours: '9 PM–5 AM', phrase: 'late at night', from: 21, to: 29 },
] as const;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0];

export interface InsightsInput {
  title: string;
  /** The length of each period, used to describe the comparison. */
  days: number;
  current: Expense[];
  previous: Expense[];
}

/** The last `days` Nigerian days, including today, and the same length before that. */
export function insightRanges(
  now: Date,
  days: number,
): { current: DateRange; previous: DateRange } {
  const end = lagosDay(now).end;
  const start = new Date(end.getTime() - days * DAY_MS);
  const previousStart = new Date(start.getTime() - days * DAY_MS);
  return { current: { start, end }, previous: { start: previousStart, end: start } };
}

/** Loads the spending and describes it. */
export async function getInsights(
  store: ExpenseStore,
  userId: number,
  now: Date,
  days: number,
): Promise<string> {
  const { current, previous } = insightRanges(now, days);
  const [spent, before] = await Promise.all([
    store.spending(userId, current),
    store.spending(userId, previous),
  ]);
  const name = days === 7 ? 'Your week' : `Last ${days} days`;
  const lastDay = new Date(current.end.getTime() - 1);
  const title = `${name}: ${formatLagosDate(current.start)} – ${formatLagosDate(lastDay)}`;
  return insightsMessage({ title, days, current: spent, previous: before });
}

/**
 * Shows where, when and on what the money went, separately for each currency.
 * If it's too long for one message, it lists fewer categories and big spends.
 */
export function insightsMessage(input: InsightsInput): string {
  let text = '';
  for (const limits of LIMITS) {
    text = buildInsights(input, limits);
    if (text.length <= MAX_MESSAGE_LENGTH) break;
  }
  return text;
}

function buildInsights({ title, days, current, previous }: InsightsInput, limits: Limits): string {
  const spending = current.filter((entry) => entry.kind === 'expense');
  const sections = CURRENCIES.flatMap((currency) => {
    const spent = spending.filter((entry) => entry.currency === currency);
    if (spent.length === 0) return [];
    const before = previous.filter(
      (entry) => entry.kind === 'expense' && entry.currency === currency,
    );
    return [currencySection(currency, spent, before, days, limits)];
  });
  if (sections.length === 0) {
    return `${title}\n\nNothing spent yet. Add an expense with /add 2500 food lunch`;
  }

  const uncategorized = spending.filter((entry) => entry.category === 'uncategorized').length;
  const note =
    uncategorized > 0
      ? [
          `${plural(uncategorized, 'bank transfer')} still ${uncategorized === 1 ? 'needs' : 'need'} a category. Send /pending to choose.`,
        ]
      : [];
  return [title, ...sections, ...note].join('\n\n');
}

function currencySection(
  currency: Currency,
  spent: Expense[],
  before: Expense[],
  days: number,
  limits: Limits,
): string {
  const money = (amountMinor: number) => formatMoney({ amountMinor, currency });
  const total = sum(spent);
  const totalBefore = sum(before);
  const share = (amount: number) => `${Math.round((amount * 100) / total)}%`;
  const period = days === 7 ? 'the week before' : `the ${days} days before`;

  // Totals
  const summary = [
    currency === 'NGN' ? 'NAIRA' : 'DOLLARS',
    `Spent: ${money(total)} in ${plural(spent.length, 'expense')}`,
  ];
  if (totalBefore === 0) {
    summary.push(`Nothing was saved for ${period}, so there's nothing to compare with yet.`);
  } else {
    const percent = Math.round(((total - totalBefore) * 100) / totalBefore);
    summary.push(
      percent === 0
        ? `About the same as ${period} (${money(totalBefore)}).`
        : `That's ${Math.abs(percent)}% ${percent > 0 ? 'more' : 'less'} than ${period} (${money(totalBefore)}).`,
    );
  }

  // Categories, biggest first, each compared with the period before.
  const categories = totalsBy(spent, (entry) => entry.category);
  const categoriesBefore = new Map(totalsBy(before, (entry) => entry.category));
  const change = (category: string, amount: number) => {
    if (totalBefore === 0) return '';
    const was = categoriesBefore.get(category);
    if (was === undefined) return ', new';
    if (amount === was) return ', same as before';
    return amount > was ? `, up ${money(amount - was)}` : `, down ${money(was - amount)}`;
  };
  const categoryLines = categories
    .slice(0, limits.categories)
    .map(
      ([category, amount]) =>
        `- ${category}: ${money(amount)} (${share(amount)}${change(category, amount)})`,
    );
  const others = categories.slice(limits.categories);
  if (others.length > 0) {
    const amount = others.reduce((total, [, amount]) => total + amount, 0);
    categoryLines.push(
      `- ${plural(others.length, 'other category', 'other categories')}: ${money(amount)} (${share(amount)})`,
    );
  }
  const [topCategory] = categories[0] ?? [''];
  const where = ['Where it went', ...categoryLines, `Top category: ${topCategory}`];

  // Time of day
  const byTime = TIMES_OF_DAY.map(() => 0);
  for (const entry of spent) byTime[timeOfDay(entry.createdAt)]! += entry.amountMinor;
  const busiestTime = TIMES_OF_DAY[byTime.indexOf(Math.max(...byTime))]!;
  const when = [
    'When you spend',
    ...TIMES_OF_DAY.map(
      ({ name, hours }, index) =>
        `- ${name} (${hours}): ${money(byTime[index]!)} (${share(byTime[index]!)})`,
    ),
    `You spend the most ${busiestTime.phrase}.`,
  ];

  // Day of the week
  const byWeekday = WEEKDAYS.map(() => 0);
  for (const entry of spent) byWeekday[lagosWeekday(entry.createdAt)]! += entry.amountMinor;
  const busiestDay = MONDAY_FIRST.reduce((best, day) =>
    byWeekday[day]! > byWeekday[best]! ? day : best,
  );
  const weekdays = [
    'By day of the week',
    ...MONDAY_FIRST.filter((day) => byWeekday[day]! > 0).map(
      (day) => `- ${WEEKDAYS[day]}: ${money(byWeekday[day]!)} (${share(byWeekday[day]!)})`,
    ),
    `${WEEKDAYS[busiestDay]} ${days === 7 ? 'was' : 'is'} your most expensive day.`,
  ];

  // Big spends, biggest first.
  const threshold = BIG_SPEND_MINOR[currency];
  const bySize = [...spent].sort(
    (a, b) => b.amountMinor - a.amountMinor || b.createdAt.getTime() - a.createdAt.getTime(),
  );
  const big = bySize.filter((entry) => entry.amountMinor >= threshold);
  let bigSpends: string[];
  if (big.length === 0) {
    bigSpends = [
      `Big spends (${money(threshold)} or more): none`,
      `Biggest single spend: ${spendLine(bySize[0]!)}`,
    ];
  } else {
    const bigTotal = sum(big);
    bigSpends = [
      `Big spends (${money(threshold)} or more): ${big.length}, ${money(bigTotal)} in total (${share(bigTotal)})`,
      ...big.slice(0, limits.bigSpends).map((entry) => `   • ${spendLine(entry)}`),
    ];
    const hidden = big.length - limits.bigSpends;
    if (hidden > 0) bigSpends.push(`   • and ${hidden} more`);
  }

  return [summary, where, when, weekdays, bigSpends].map((lines) => lines.join('\n')).join('\n\n');
}

function spendLine(entry: Expense): string {
  const name = entry.note ? ` (${shorten(entry.note)})` : '';
  return `${formatMoney(entry)} - ${entry.category}${name}, ${formatLagosDateTime(entry.createdAt)}`;
}

function timeOfDay(at: Date): number {
  const hour = lagosHour(at);
  return TIMES_OF_DAY.findIndex(
    ({ from, to }) => (hour >= from && hour < to) || (hour + 24 >= from && hour + 24 < to),
  );
}

/** Totals for each key, biggest first, then by name. */
function totalsBy(entries: Expense[], key: (entry: Expense) => string): [string, number][] {
  const totals = new Map<string, number>();
  for (const entry of entries) {
    totals.set(key(entry), (totals.get(key(entry)) ?? 0) + entry.amountMinor);
  }
  return [...totals].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
}

function sum(entries: Expense[]): number {
  return entries.reduce((total, entry) => total + entry.amountMinor, 0);
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function shorten(text: string): string {
  const characters = [...text];
  return characters.length > MAX_NAME_LENGTH
    ? `${characters.slice(0, MAX_NAME_LENGTH - 1).join('')}…`
    : text;
}
