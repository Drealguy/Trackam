import type { CategoryTotal, Expense, Kind } from '../database/expenses.js';
import { formatLagosDate, formatLagosMonth } from '../utils/dates.js';
import { CURRENCIES, formatMoney, type Currency, type Money } from '../utils/money.js';
import type { StartingBalance } from './balances.js';

// Keeps replies within Telegram's 4,096-character limit.
const MAX_CATEGORIES = 20;
// Leaves room for a note after the stats in the night message.
const MAX_STATS_LENGTH = 3600;
const MAX_NAME_LENGTH = 60;
// Tried in order until /stats fits. The last one always fits.
const STATS_LIMITS = [
  { categories: 20, entries: 200 },
  { categories: 20, entries: 60 },
  { categories: 20, entries: 40 },
  { categories: 20, entries: 25 },
  { categories: 20, entries: 10 },
  { categories: 8, entries: 25 },
  { categories: 8, entries: 10 },
  { categories: 8, entries: 0 },
] as const;

export const HELP_TEXT = `Trackam keeps track of your money in and out.

/add 2500 food lunch - add a naira expense
/add $20 software hosting - add a dollar expense
/income 50000 salary November - add money you received
/opening 50000 - set the balance you started this month with
/opening - see this month's opening balance
/stats - this month's money in and out, and what should be left
/stats today - today's money in and out
/today - today's spending
/month - this month's spending by category
/insights - when and where you spend most, over the last 30 days
/insights week - the same for the last 7 days
/recent - your last 10 entries
/undo - delete your latest entry by date, money in or out
/pending - choose categories for bank expenses
/help - show this message

The category or source must be one word. The note is optional.
For dollars, put $ before the amount.
Naira and dollar totals are kept separate.`;

export function describeExpense(
  expense: Money & { category: string; note: string | null; kind?: Kind },
): string {
  const note = expense.note ? ` (${expense.note})` : '';
  const sign = expense.kind === 'income' ? '+' : '';
  return `${sign}${formatMoney(expense)} - ${expense.category}${note}`;
}

export function recentMessage(expenses: Expense[]): string {
  if (expenses.length === 0) return 'Nothing saved yet. Add an expense with /add 2500 food lunch';
  const lines = expenses.map(
    (expense) => `${formatLagosDate(expense.createdAt)}: ${describeExpense(expense)}`,
  );
  return ['Recent entries', ...lines].join('\n');
}

function sum(totals: CategoryTotal[]): number {
  return totals.reduce((total, item) => total + item.amountMinor, 0);
}

function categoryLines(items: CategoryTotal[], limit: number): string[] {
  const lines = items.slice(0, limit).map((item) => `- ${item.category}: ${formatMoney(item)}`);
  const others = items.slice(limit);
  const [first] = others;
  if (first) {
    const total = { amountMinor: sum(others), currency: first.currency };
    lines.push(`- all others: ${formatMoney(total)}`);
  }
  return lines;
}

function formatSigned(amountMinor: number, currency: Currency, plus = ''): string {
  const sign = amountMinor < 0 ? '-' : amountMinor > 0 ? plus : '';
  return sign + formatMoney({ amountMinor: Math.abs(amountMinor), currency });
}

export function openingMessage(month: string, openings: Money[]): string {
  const lines = CURRENCIES.flatMap((currency) =>
    openings.filter((item) => item.currency === currency).map((item) => formatMoney(item)),
  );
  const current =
    lines.length > 0
      ? `Opening balance for ${month}: ${lines.join(' and ')}`
      : `No opening balance for ${month} yet.`;
  return `${current}

Send the balance you had at the start of the month, before any of this month's money in or out.
Example: /opening 50000
For dollars: /opening $20
Sending it again replaces the old amount.`;
}

export interface Stats {
  title: string;
  income: CategoryTotal[];
  expenses: CategoryTotal[];
  openings?: Money[];
  /** Shown by name under each category, newest first. The totals don't depend on these. */
  entries?: Expense[];
  showDates?: boolean;
}

/** The recipient for a bank transfer, or the note for anything added by hand. */
function entryLine(entry: Expense, showDates: boolean): string {
  const name = [...(entry.note ?? 'no note')];
  const shortName =
    name.length > MAX_NAME_LENGTH
      ? `${name.slice(0, MAX_NAME_LENGTH - 1).join('')}…`
      : name.join('');
  const date = showDates ? `, ${formatLagosDate(entry.createdAt)}` : '';
  return `   • ${formatMoney(entry)} - ${shortName}${date}`;
}

function buildStats(
  { title, income, expenses, openings = [], entries = [], showDates = false }: Stats,
  limits: (typeof STATS_LIMITS)[number],
): string {
  const listed = entries.slice(0, limits.entries);
  let shown = 0;

  function list(kind: Kind, currency: Currency, totals: CategoryTotal[]): string[] {
    return categoryLines(totals, limits.categories).flatMap((line, index) => {
      // The last line can be "all others", which has no category of its own.
      const total = index < limits.categories ? totals[index] : undefined;
      const details = listed.filter(
        (entry) =>
          entry.kind === kind && entry.currency === currency && entry.category === total?.category,
      );
      shown += details.length;
      return [line, ...details.map((entry) => entryLine(entry, showDates))];
    });
  }

  const sections = CURRENCIES.flatMap((currency) => {
    const [moneyIn, moneyOut] = [income, expenses].map((totals) =>
      totals
        .filter((item) => item.currency === currency)
        .sort((a, b) => b.amountMinor - a.amountMinor),
    ) as [CategoryTotal[], CategoryTotal[]];
    const opening = openings.find((item) => item.currency === currency);
    if (!opening && moneyIn.length === 0 && moneyOut.length === 0) return [];

    const difference = sum(moneyIn) - sum(moneyOut);
    return [
      [
        currency === 'NGN' ? 'NAIRA' : 'DOLLARS',
        ...(opening ? [`Opening balance: ${formatSigned(opening.amountMinor, currency)}`, ''] : []),
        `Money in: ${formatMoney({ amountMinor: sum(moneyIn), currency })}`,
        ...list('income', currency, moneyIn),
        '',
        `Money out: ${formatMoney({ amountMinor: sum(moneyOut), currency })}`,
        ...list('expense', currency, moneyOut),
        '',
        `Difference: ${formatSigned(difference, currency, '+')}`,
        ...(opening
          ? [`Expected balance: ${formatSigned(opening.amountMinor + difference, currency)}`]
          : []),
      ].join('\n'),
    ];
  });

  if (sections.length === 0) return `${title}: nothing saved yet.`;
  const note =
    shown < entries.length || entries.length >= STATS_LIMITS[0].entries
      ? ["Some entries may not be listed, but they're all included in the totals."]
      : [];
  return [title, ...sections, ...note].join('\n\n');
}

/**
 * Shows money in, money out and the difference, separately for each currency.
 * With an opening balance, it also shows how much should be left. If it's too
 * long for one message, it lists fewer entries. The totals are always complete.
 */
export function statsMessage(stats: Stats): string {
  let text = '';
  for (const limits of STATS_LIMITS) {
    text = buildStats(stats, limits);
    if (text.length <= MAX_STATS_LENGTH) break;
  }
  return text;
}

function carriedOverNote(now: Date, balances: StartingBalance[]): string[] {
  if (!balances.some((balance) => balance.carriedOver)) return [];
  return [
    `An opening balance for ${formatLagosMonth(now)} isn't set, so this carries on from last month. Send the real balance you had at the start of the month, for example: /opening 50000`,
  ];
}

export function morningMessage(now: Date, balances: StartingBalance[]): string {
  const title = `Good morning! ${formatLagosDate(now)}`;
  if (balances.length === 0) {
    return `${title}\n\nI can't work out what you're starting today with yet. Send the balance you had at the start of the month, for example: /opening 50000`;
  }
  const amounts = balances.map((item) => formatSigned(item.amountMinor, item.currency));
  return [
    title,
    ["You're starting today with:", ...amounts].join('\n'),
    "This is worked out from what's in Trackam, so your real balance may be different.",
    ...carriedOverNote(now, balances),
  ].join('\n\n');
}

export function nightMessage(
  now: Date,
  stats: Pick<Stats, 'income' | 'expenses' | 'entries'>,
  balances: StartingBalance[],
): string {
  const title = `Your day: ${formatLagosDate(now)}`;
  return [
    statsMessage({ ...stats, title, openings: balances }),
    ...carriedOverNote(now, balances),
  ].join('\n\n');
}

export function totalsMessage(title: string, totals: CategoryTotal[], byCategory: boolean): string {
  if (totals.length === 0) return `${title}: no expenses yet.`;

  const sections = CURRENCIES.flatMap((currency) => {
    const items = totals
      .filter((item) => item.currency === currency)
      .sort((a, b) => b.amountMinor - a.amountMinor);
    if (items.length === 0) return [];

    const lines = [`Total: ${formatMoney({ amountMinor: sum(items), currency })}`];
    if (byCategory) {
      lines.push(...categoryLines(items, MAX_CATEGORIES));
    }
    return [lines.join('\n')];
  });

  return [title, ...sections].join('\n\n');
}
