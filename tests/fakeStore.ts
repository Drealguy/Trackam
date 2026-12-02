import type { CategoryTotal, Expense, ExpenseStore } from '../src/database/expenses.js';
import type { Money } from '../src/utils/money.js';

interface Row extends Expense {
  userId: number;
  messageId?: number;
  bank: boolean;
  needsCategory: boolean;
  asked: boolean;
}

/** Keeps expenses in memory, so tests never contact Supabase. */
export function fakeStore() {
  const rows: Row[] = [];
  const openings = new Map<string, Money>();
  const reports = new Set<string>();
  let nextId = 1;
  const toExpense = (row: Row): Expense => ({
    id: row.id,
    kind: row.kind,
    amountMinor: row.amountMinor,
    currency: row.currency,
    category: row.category,
    note: row.note,
    createdAt: row.createdAt,
  });
  const findBank = (userId: number, id: number) =>
    rows.find((row) => row.userId === userId && row.id === id && row.bank);

  /** Adds a bank expense the way the Gmail script does. */
  function addBank(userId: number, changes: Partial<Row> = {}): number {
    const id = nextId++;
    rows.push({
      id,
      userId,
      kind: 'expense',
      amountMinor: 200_000,
      currency: 'NGN',
      category: 'uncategorized',
      note: 'EXAMPLE SHOP',
      createdAt: new Date('2026-11-30T22:17:09Z'),
      bank: true,
      needsCategory: true,
      asked: false,
      ...changes,
    });
    return id;
  }

  const store: ExpenseStore = {
    async add(expense) {
      // Slower than the other methods, so the order test is meaningful.
      await new Promise((resolve) => setTimeout(resolve, 20));
      const { userId, messageId } = expense;
      if (rows.some((r) => r.userId === userId && r.messageId === messageId)) return false;
      rows.push({ ...expense, id: nextId++, bank: false, needsCategory: false, asked: false });
      return true;
    },
    async recent(userId, limit) {
      return rows
        .filter((r) => r.userId === userId)
        .reverse()
        .slice(0, limit)
        .map(toExpense);
    },
    async entries(userId, { start, end }) {
      return rows
        .filter((r) => r.userId === userId && r.createdAt >= start && r.createdAt < end)
        .reverse()
        .map(toExpense);
    },
    async spending(userId, { start, end }) {
      return rows
        .filter(
          (r) =>
            r.userId === userId &&
            r.kind === 'expense' &&
            r.createdAt >= start &&
            r.createdAt < end,
        )
        .map(toExpense);
    },
    async removeLatest(userId) {
      const index = rows.findLastIndex((r) => r.userId === userId);
      const [removed] = index < 0 ? [] : rows.splice(index, 1);
      return removed ? toExpense(removed) : null;
    },
    async totals(userId, { start, end }, kind) {
      const totals = new Map<string, CategoryTotal>();
      for (const row of rows) {
        if (row.kind !== kind) continue;
        if (row.userId !== userId || row.createdAt < start || row.createdAt >= end) continue;
        const key = `${row.currency} ${row.category}`;
        const amountMinor = (totals.get(key)?.amountMinor ?? 0) + row.amountMinor;
        totals.set(key, { currency: row.currency, category: row.category, amountMinor });
      }
      return [...totals.values()];
    },
    async setOpening(userId, month, opening) {
      openings.set(`${userId} ${month} ${opening.currency}`, opening);
    },
    async openings(userId, month) {
      return [...openings]
        .filter(([key]) => key.startsWith(`${userId} ${month} `))
        .map(([, v]) => v);
    },
    async claimReport(userId, day, kind) {
      const key = `${userId} ${day} ${kind}`;
      if (reports.has(key)) return false;
      reports.add(key);
      return true;
    },
    async releaseReport(userId, day, kind) {
      reports.delete(`${userId} ${day} ${kind}`);
    },
    async needingCategory(userId, { limit, onlyNew }) {
      return rows
        .filter((r) => r.userId === userId && r.needsCategory && !(onlyNew && r.asked))
        .slice(0, limit)
        .map(toExpense);
    },
    async markAsked(userId, expenseId) {
      const row = findBank(userId, expenseId);
      if (row) row.asked = true;
    },
    async recentCategories(userId) {
      const used = rows
        .filter((r) => r.userId === userId && r.kind === 'expense' && !r.needsCategory)
        .reverse();
      return [...new Set(used.map((r) => r.category))];
    },
    async getBankExpense(userId, expenseId) {
      const row = findBank(userId, expenseId);
      return row ? toExpense(row) : null;
    },
    async setCategory(userId, expenseId, category) {
      const row = findBank(userId, expenseId);
      if (!row) return null;
      Object.assign(row, { category, needsCategory: false });
      return toExpense(row);
    },
    async removeBankExpense(userId, expenseId) {
      const row = findBank(userId, expenseId);
      if (!row) return null;
      rows.splice(rows.indexOf(row), 1);
      return toExpense(row);
    },
  };
  return { store, rows, addBank };
}
