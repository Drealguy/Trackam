import { z } from 'zod';
import type { Kind } from '../database/expenses.js';
import { parseMoney, type Money } from '../utils/money.js';

const categorySchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^\S{1,30}$/);

/** Returns a one-word category in lowercase, or null if it isn't valid. */
export function parseCategory(text: string): string | null {
  const result = categorySchema.safeParse(text);
  return result.success ? result.data : null;
}

const USAGE: Record<Kind, string> = {
  expense: 'Use: /add amount category note\nExample: /add 2500 food lunch',
  income: 'Use: /income amount source note\nExample: /income 50000 salary November',
};

const detailsSchema = z.object({
  category: z.string().min(1).max(30),
  note: z.string().max(200),
});

export type AddInput = Money & { category: string; note: string | null };
export type AddInputResult = { ok: true; value: AddInput } | { ok: false; message: string };

/** Reads the text after /add or /income: an amount, one word and an optional note. */
export function parseAddInput(text: string, kind: Kind = 'expense'): AddInputResult {
  const [amount = '', category = '', ...noteWords] = text.trim().split(/\s+/);
  if (!amount || !category) {
    return { ok: false, message: USAGE[kind] };
  }

  const money = parseMoney(amount);
  if (!money) {
    return {
      ok: false,
      message:
        'That amount is not valid. Use a number from 0.01 to 1 billion with up to two decimal places, such as 2500, 2,500.50 or $20.',
    };
  }

  const details = detailsSchema.safeParse({
    category: category.toLowerCase(),
    note: noteWords.join(' '),
  });
  if (!details.success) {
    return {
      ok: false,
      message: `Keep the ${kind === 'income' ? 'source' : 'category'} to 30 characters and the note to 200 characters.`,
    };
  }

  return {
    ok: true,
    value: { ...money, category: details.data.category, note: details.data.note || null },
  };
}
