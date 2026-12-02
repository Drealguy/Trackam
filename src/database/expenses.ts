import { z } from 'zod';
import type { DateRange } from '../utils/dates.js';
import { CURRENCIES, type Money } from '../utils/money.js';
import { checkError as check, createDatabase } from './client.js';

const RECENT_CATEGORY_ROWS = 500;
const MAX_ENTRIES = 200;
// Supabase returns at most 1,000 rows at a time, so spending() loads them in pages.
const SPENDING_PAGE_SIZE = 1000;
const MAX_SPENDING_ROWS = 10_000;
const KINDS = ['expense', 'income'] as const;
const COLUMNS = 'id, kind, amount_minor, currency, category, note, created_at';

const expenseSchema = z
  .object({
    id: z.number().int(),
    kind: z.enum(KINDS),
    amount_minor: z.number().int().positive(),
    currency: z.enum(CURRENCIES),
    category: z.string(),
    note: z.string().nullable(),
    created_at: z.string(),
  })
  .transform((row) => ({
    id: row.id,
    kind: row.kind,
    amountMinor: row.amount_minor,
    currency: row.currency,
    category: row.category,
    note: row.note,
    createdAt: new Date(row.created_at),
  }));

const totalSchema = z
  .object({
    currency: z.enum(CURRENCIES),
    category: z.string(),
    total_minor: z.number().int().positive(),
  })
  .transform((row) => ({
    currency: row.currency,
    category: row.category,
    amountMinor: row.total_minor,
  }));

/** Money out is an expense. Money in is income. */
export type Kind = (typeof KINDS)[number];
export type ReportKind = 'morning' | 'night' | 'weekly';
/** A saved entry. Despite the name, it can also be income: check `kind`. */
export type Expense = z.infer<typeof expenseSchema>;
export type CategoryTotal = z.infer<typeof totalSchema>;

const openingSchema = z
  .object({ currency: z.enum(CURRENCIES), amount_minor: z.number().int().nonnegative() })
  .transform((row): Money => ({ currency: row.currency, amountMinor: row.amount_minor }));

export interface NewExpense extends Money {
  userId: number;
  messageId: number;
  kind: Kind;
  category: string;
  note: string | null;
  createdAt: Date;
}

/** Every method is limited to one Telegram user. */
export interface ExpenseStore {
  /** Returns false if this message was already saved. */
  add(expense: NewExpense): Promise<boolean>;
  recent(userId: number, limit: number): Promise<Expense[]>;
  /** Up to 200 entries from a period, newest first. Use totals() for exact totals. */
  entries(userId: number, range: DateRange): Promise<Expense[]>;
  /** Every expense (money out only) from a period, oldest first, up to 10,000. */
  spending(userId: number, range: DateRange): Promise<Expense[]>;
  /** Deletes and returns the latest entry, money in or out, or returns null if there isn't one. */
  removeLatest(userId: number): Promise<Expense | null>;
  totals(userId: number, range: DateRange, kind: Kind): Promise<CategoryTotal[]>;

  /** Saves the month's opening balance, replacing any earlier one in that currency. */
  setOpening(userId: number, month: string, opening: Money): Promise<void>;
  /** The month's opening balances, at most one for each currency. */
  openings(userId: number, month: string): Promise<Money[]>;

  /** Records a daily message before it's sent. Returns false if it's already recorded. */
  claimReport(userId: number, day: string, kind: ReportKind): Promise<boolean>;
  /** Removes the record of a message that couldn't be sent, so it can be tried again. */
  releaseReport(userId: number, day: string, kind: ReportKind): Promise<void>;

  /** Bank expenses without a category, oldest first. */
  needingCategory(
    userId: number,
    options: { limit: number; onlyNew?: boolean },
  ): Promise<Expense[]>;
  markAsked(userId: number, expenseId: number): Promise<void>;
  /** Expense categories already used, most recent first. */
  recentCategories(userId: number): Promise<string[]>;

  // These only work on bank expenses. They return null if there isn't a match.
  getBankExpense(userId: number, expenseId: number): Promise<Expense | null>;
  setCategory(userId: number, expenseId: number, category: string): Promise<Expense | null>;
  removeBankExpense(userId: number, expenseId: number): Promise<Expense | null>;
}

export function createExpenseStore(url: string, secretKey: string): ExpenseStore {
  const db = createDatabase(url, secretKey);

  async function recent(userId: number, limit: number): Promise<Expense[]> {
    const { data, error } = await db
      .from('expenses')
      .select(COLUMNS)
      .eq('telegram_user_id', userId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit);
    check('load expenses', error);
    return z.array(expenseSchema).parse(data);
  }

  return {
    recent,

    async add(expense) {
      const { data, error } = await db
        .from('expenses')
        .upsert(
          {
            telegram_user_id: expense.userId,
            telegram_message_id: expense.messageId,
            kind: expense.kind,
            amount_minor: expense.amountMinor,
            currency: expense.currency,
            category: expense.category,
            note: expense.note,
            created_at: expense.createdAt.toISOString(),
          },
          { onConflict: 'telegram_user_id,telegram_message_id', ignoreDuplicates: true },
        )
        .select('id');
      check('save the expense', error);
      return (data ?? []).length > 0;
    },

    async entries(userId, range) {
      const { data, error } = await db
        .from('expenses')
        .select(COLUMNS)
        .eq('telegram_user_id', userId)
        .gte('created_at', range.start.toISOString())
        .lt('created_at', range.end.toISOString())
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(MAX_ENTRIES);
      check('load entries', error);
      return z.array(expenseSchema).parse(data);
    },

    async spending(userId, range) {
      const rows: Expense[] = [];
      for (let from = 0; from < MAX_SPENDING_ROWS; from += SPENDING_PAGE_SIZE) {
        const { data, error } = await db
          .from('expenses')
          .select(COLUMNS)
          .eq('telegram_user_id', userId)
          .eq('kind', 'expense')
          .gte('created_at', range.start.toISOString())
          .lt('created_at', range.end.toISOString())
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, from + SPENDING_PAGE_SIZE - 1);
        check('load spending', error);
        const page = z.array(expenseSchema).parse(data);
        rows.push(...page);
        if (page.length < SPENDING_PAGE_SIZE) break;
      }
      return rows;
    },

    async removeLatest(userId) {
      const [latest] = await recent(userId, 1);
      if (!latest) return null;
      const { error } = await db
        .from('expenses')
        .delete()
        .eq('telegram_user_id', userId)
        .eq('id', latest.id);
      check('delete the expense', error);
      return latest;
    },

    async totals(userId, range, kind) {
      const { data, error } = await db.rpc('get_totals', {
        p_user_id: userId,
        p_kind: kind,
        p_start: range.start.toISOString(),
        p_end: range.end.toISOString(),
      });
      check('load totals', error);
      return z.array(totalSchema).parse(data);
    },

    async setOpening(userId, month, opening) {
      const { error } = await db.from('opening_balances').upsert(
        {
          telegram_user_id: userId,
          month,
          currency: opening.currency,
          amount_minor: opening.amountMinor,
        },
        { onConflict: 'telegram_user_id,month,currency' },
      );
      check('save the opening balance', error);
    },

    async openings(userId, month) {
      const { data, error } = await db
        .from('opening_balances')
        .select('currency, amount_minor')
        .eq('telegram_user_id', userId)
        .eq('month', month);
      check('load the opening balance', error);
      return z.array(openingSchema).parse(data);
    },

    async claimReport(userId, day, kind) {
      const { data, error } = await db
        .from('daily_reports')
        .upsert(
          { telegram_user_id: userId, day, kind },
          { onConflict: 'telegram_user_id,day,kind', ignoreDuplicates: true },
        )
        .select('kind');
      check('record the daily message', error);
      return (data ?? []).length > 0;
    },

    async releaseReport(userId, day, kind) {
      const { error } = await db
        .from('daily_reports')
        .delete()
        .eq('telegram_user_id', userId)
        .eq('day', day)
        .eq('kind', kind);
      check('reset the daily message', error);
    },

    async needingCategory(userId, { limit, onlyNew = false }) {
      let query = db
        .from('expenses')
        .select(COLUMNS)
        .eq('telegram_user_id', userId)
        .eq('needs_category', true);
      if (onlyNew) query = query.is('asked_at', null);
      const { data, error } = await query
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(limit);
      check('load expenses without a category', error);
      return z.array(expenseSchema).parse(data);
    },

    async markAsked(userId, expenseId) {
      const { error } = await db
        .from('expenses')
        .update({ asked_at: new Date().toISOString() })
        .eq('telegram_user_id', userId)
        .eq('id', expenseId);
      check('update the expense', error);
    },

    async recentCategories(userId) {
      const { data, error } = await db
        .from('expenses')
        .select('category')
        .eq('telegram_user_id', userId)
        .eq('kind', 'expense')
        .eq('needs_category', false)
        .order('created_at', { ascending: false })
        .limit(RECENT_CATEGORY_ROWS);
      check('load categories', error);
      const rows = z.array(z.object({ category: z.string() })).parse(data);
      return [...new Set(rows.map((row) => row.category))];
    },

    async getBankExpense(userId, expenseId) {
      const { data, error } = await db
        .from('expenses')
        .select(COLUMNS)
        .eq('telegram_user_id', userId)
        .eq('id', expenseId)
        .not('bank_transaction_id', 'is', null);
      check('load the expense', error);
      return z.array(expenseSchema).parse(data)[0] ?? null;
    },

    async setCategory(userId, expenseId, category) {
      const { data, error } = await db
        .from('expenses')
        .update({ category, needs_category: false })
        .eq('telegram_user_id', userId)
        .eq('id', expenseId)
        .not('bank_transaction_id', 'is', null)
        .select(COLUMNS);
      check('save the category', error);
      return z.array(expenseSchema).parse(data)[0] ?? null;
    },

    async removeBankExpense(userId, expenseId) {
      const { data, error } = await db
        .from('expenses')
        .delete()
        .eq('telegram_user_id', userId)
        .eq('id', expenseId)
        .not('bank_transaction_id', 'is', null)
        .select(COLUMNS);
      check('delete the expense', error);
      return z.array(expenseSchema).parse(data)[0] ?? null;
    },
  };
}
