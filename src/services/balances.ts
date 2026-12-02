import type { ExpenseStore } from '../database/expenses.js';
import { lagosDay, lagosMonth, lagosMonthKey } from '../utils/dates.js';
import { CURRENCIES, type Money } from '../utils/money.js';

export interface StartingBalance extends Money {
  /** True if it continues from last month because this month's opening balance isn't set. */
  carriedOver: boolean;
}

/**
 * Works out the expected balance at the start of the day, for each currency:
 * opening balance + money in - money out, up to midnight. It can be negative.
 */
export async function getStartingBalances(
  store: ExpenseStore,
  userId: number,
  now: Date,
): Promise<StartingBalance[]> {
  const end = lagosDay(now).start;
  const thisMonth = lagosMonth(now).start;
  const lastMonth = lagosMonth(new Date(thisMonth.getTime() - 1)).start;
  const [current, previous] = await Promise.all([
    store.openings(userId, lagosMonthKey(thisMonth)),
    store.openings(userId, lagosMonthKey(lastMonth)),
  ]);

  const balances: StartingBalance[] = [];
  for (const currency of CURRENCIES) {
    const isCurrency = (item: Money) => item.currency === currency;
    const currentOpening = current.find(isCurrency);
    const opening = currentOpening ?? previous.find(isCurrency);
    if (!opening) continue;

    const range = { start: currentOpening ? thisMonth : lastMonth, end };
    const [income, expenses] = await Promise.all([
      store.totals(userId, range, 'income'),
      store.totals(userId, range, 'expense'),
    ]);
    const sum = (items: Money[]) =>
      items.filter(isCurrency).reduce((total, item) => total + item.amountMinor, 0);
    balances.push({
      currency,
      amountMinor: opening.amountMinor + sum(income) - sum(expenses),
      carriedOver: !currentOpening,
    });
  }
  return balances;
}
