import { Markup, type Context, type Telegraf, type Telegram } from 'telegraf';
import { message } from 'telegraf/filters';
import type { Expense, ExpenseStore } from '../database/expenses.js';
import { parseCategory } from '../services/addInput.js';
import { describeExpense } from '../services/messages.js';
import { repeat } from '../utils/async.js';
import { formatLagosDateTime } from '../utils/dates.js';
import { safeErrorMessage } from '../utils/errors.js';
import { formatMoney } from '../utils/money.js';

const DEFAULT_CATEGORIES = ['food', 'transport', 'data', 'bills'];
const MAX_CATEGORY_BUTTONS = 12;
const BUTTONS_PER_ROW = 3;
const MAX_BUTTON_DATA_BYTES = 64; // Telegram's limit.
const QUESTIONS_AT_ONCE = 10;
const CHECK_INTERVAL_MS = 30_000;
const CHECK_TIMEOUT_MS = 60_000;

const NOT_FOUND = 'That expense has already been deleted.';
const NEW_CATEGORY_PROMPT = /^New category for expense #(\d{1,15})\n/;

function describeTransfer(expense: Expense): string {
  return `${formatMoney(expense)} to ${expense.note ?? 'unknown'}`;
}

function questionText(expense: Expense): string {
  const date = formatLagosDateTime(expense.createdAt);
  return `${describeTransfer(expense)}\n${date}. What was this for?`;
}

function questionButtons(expense: Expense, recentCategories: string[]) {
  const categories = [...new Set([...recentCategories, ...DEFAULT_CATEGORIES])]
    .map((category) => ({ category, data: `category:${expense.id}:${category}` }))
    .filter(({ data }) => Buffer.byteLength(data) <= MAX_BUTTON_DATA_BYTES)
    .slice(0, MAX_CATEGORY_BUTTONS)
    .map(({ category, data }) => Markup.button.callback(category, data));

  const rows = [];
  for (let i = 0; i < categories.length; i += BUTTONS_PER_ROW) {
    rows.push(categories.slice(i, i + BUTTONS_PER_ROW));
  }
  rows.push([
    Markup.button.callback('+ New category', `new:${expense.id}`),
    Markup.button.callback('Not an expense', `remove:${expense.id}`),
  ]);
  return Markup.inlineKeyboard(rows);
}

function changeButton(expense: Expense) {
  return Markup.inlineKeyboard([Markup.button.callback('Change category', `change:${expense.id}`)]);
}

async function sendQuestions(
  telegram: Telegram,
  store: ExpenseStore,
  userId: number,
  expenses: Expense[],
  onSent: (expense: Expense) => void = () => {},
): Promise<void> {
  if (expenses.length === 0) return;
  const categories = await store.recentCategories(userId);
  for (const expense of expenses) {
    await telegram.sendMessage(userId, questionText(expense), questionButtons(expense, categories));
    onSent(expense);
    await store.markAsked(userId, expense.id);
  }
}

/** Replaces the question after a button is tapped. */
async function updateQuestion(
  ctx: Context,
  text: string,
  buttons?: ReturnType<typeof Markup.inlineKeyboard>,
): Promise<void> {
  // This only stops the button's loading icon. It fails for old taps, which is fine.
  await ctx.answerCbQuery().catch(() => undefined);
  try {
    await ctx.editMessageText(text, buttons);
  } catch (error) {
    // A double tap makes the same change twice.
    if (!safeErrorMessage(error).includes('message is not modified')) throw error;
  }
}

function askForNewCategory(ctx: Context, expense: Expense, problem = '') {
  // The expense number is in the text, so replies still work after a restart.
  return ctx.reply(
    `New category for expense #${expense.id}\n${describeTransfer(expense)}\n\n${problem}Reply to this message with one word.`,
    Markup.forceReply(),
  );
}

export function registerBankQuestions(bot: Telegraf, store: ExpenseStore): void {
  bot.command('pending', async (ctx) => {
    const expenses = await store.needingCategory(ctx.from.id, { limit: QUESTIONS_AT_ONCE });
    if (expenses.length === 0) return ctx.reply('All your bank expenses have a category.');
    return sendQuestions(ctx.telegram, store, ctx.from.id, expenses);
  });

  bot.action(/^category:(\d{1,15}):(\S+)$/, async (ctx) => {
    const category = parseCategory(ctx.match[2] ?? '');
    if (!category) return;
    const expense = await store.setCategory(ctx.from.id, Number(ctx.match[1]), category);
    if (!expense) return updateQuestion(ctx, NOT_FOUND);
    return updateQuestion(ctx, `Saved: ${describeExpense(expense)}`, changeButton(expense));
  });

  bot.action(/^change:(\d{1,15})$/, async (ctx) => {
    const expense = await store.getBankExpense(ctx.from.id, Number(ctx.match[1]));
    if (!expense) return updateQuestion(ctx, NOT_FOUND);
    const categories = await store.recentCategories(ctx.from.id);
    return updateQuestion(ctx, questionText(expense), questionButtons(expense, categories));
  });

  bot.action(/^remove:(\d{1,15})$/, async (ctx) => {
    const expense = await store.removeBankExpense(ctx.from.id, Number(ctx.match[1]));
    return updateQuestion(
      ctx,
      expense ? `Not counted as an expense: ${describeTransfer(expense)}` : NOT_FOUND,
    );
  });

  bot.action(/^new:(\d{1,15})$/, async (ctx) => {
    const expense = await store.getBankExpense(ctx.from.id, Number(ctx.match[1]));
    if (!expense) return updateQuestion(ctx, NOT_FOUND);
    await ctx.answerCbQuery().catch(() => undefined);
    await askForNewCategory(ctx, expense);
    // The new message replaces the question. /pending brings the question back.
    await ctx.deleteMessage().catch(() => undefined);
  });

  bot.on(message('text'), async (ctx, next) => {
    const prompt = ctx.message.reply_to_message;
    const isPrompt = prompt && 'text' in prompt && prompt.from?.id === ctx.botInfo.id;
    const id = isPrompt ? NEW_CATEGORY_PROMPT.exec(prompt.text)?.[1] : undefined;
    if (!id || ctx.message.text.startsWith('/')) return next();

    const category = parseCategory(ctx.message.text);
    if (!category) {
      const expense = await store.getBankExpense(ctx.from.id, Number(id));
      if (!expense) return ctx.reply(NOT_FOUND);
      return askForNewCategory(ctx, expense, 'Use one word of up to 30 characters. ');
    }
    const expense = await store.setCategory(ctx.from.id, Number(id), category);
    if (!expense) return ctx.reply(NOT_FOUND);
    return ctx.reply(`Saved: ${describeExpense(expense)}`, changeButton(expense));
  });
}

/**
 * Asks about new bank expenses once.
 * `sent` prevents repeated questions if one is sent but can't be marked as asked.
 */
export async function askNewQuestions(
  telegram: Telegram,
  store: ExpenseStore,
  userIds: ReadonlySet<number>,
  sent: Set<number>,
): Promise<void> {
  for (const userId of userIds) {
    const expenses = await store.needingCategory(userId, {
      limit: QUESTIONS_AT_ONCE,
      onlyNew: true,
    });
    for (const expense of expenses.filter(({ id }) => sent.has(id))) {
      await store.markAsked(userId, expense.id);
    }
    const unsent = expenses.filter(({ id }) => !sent.has(id));
    await sendQuestions(telegram, store, userId, unsent, ({ id }) => sent.add(id));
  }
}

/** Regularly asks about new bank expenses. Returns a function that stops it. */
export function startBankQuestions(
  telegram: Telegram,
  store: ExpenseStore,
  userIds: ReadonlySet<number>,
  intervalMs = CHECK_INTERVAL_MS,
): () => void {
  let lastError = '';
  const sent = new Set<number>();

  return repeat(
    async () => {
      await askNewQuestions(telegram, store, userIds, sent);
      lastError = '';
    },
    {
      intervalMs,
      timeoutMs: CHECK_TIMEOUT_MS,
      onError: (error) => {
        // Logs a continuing problem once, not at every check.
        const text = safeErrorMessage(error);
        if (text !== lastError) console.error('Could not check for bank expenses:', text);
        lastError = text;
      },
    },
  );
}
