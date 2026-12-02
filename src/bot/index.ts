import { Telegraf } from 'telegraf';
import { registerCommands } from '../commands/index.js';
import type { ExpenseStore } from '../database/expenses.js';
import { createQueue, withTimeout } from '../utils/async.js';
import { safeErrorMessage } from '../utils/errors.js';

const HANDLER_TIMEOUT_MS = 60_000;
const ERROR_REPLY_TIMEOUT_MS = 10_000;

export function createBot(
  token: string,
  allowedUserIds: ReadonlySet<number>,
  store: ExpenseStore,
): Telegraf {
  // The queue below sets its own time limit, which doesn't include waiting time.
  const bot = new Telegraf(token, { handlerTimeout: Infinity });
  const enqueue = createQueue(HANDLER_TIMEOUT_MS);

  bot.catch(async (error, ctx) => {
    console.error('Could not handle a message:', safeErrorMessage(error));
    try {
      const reply = ctx.reply('Something went wrong. Check /recent before you try again.');
      await withTimeout(reply, ERROR_REPLY_TIMEOUT_MS);
    } catch (replyError) {
      console.error('Could not send the error reply:', safeErrorMessage(replyError));
    }
  });

  // Telegraf can handle messages at the same time. This keeps /add and /undo in order.
  bot.use((_ctx, next) => enqueue(next));

  // Only approved people can use the bot, and only in private chats.
  bot.use(async (ctx, next) => {
    if (ctx.chat?.type !== 'private' || !ctx.from) return;
    if (allowedUserIds.has(ctx.from.id)) return next();
    if (allowedUserIds.size === 0) {
      await ctx.reply(
        `Your Telegram ID is ${ctx.from.id}\n\nIf this is your bot, add the ID to ALLOWED_TELEGRAM_USER_IDS in .env, then restart the bot.`,
      );
    }
  });

  registerCommands(bot, store);
  return bot;
}
