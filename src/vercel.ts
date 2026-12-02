import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Telegraf } from 'telegraf';
import type { Update } from 'telegraf/types';
import { z } from 'zod';
import { askNewQuestions } from './bot/bankQuestions.js';
import { sendDailyReports } from './bot/dailyReports.js';
import { createBot } from './bot/index.js';
import { claimUpdate, findImportKeyOwner } from './database/access.js';
import { createDatabase } from './database/client.js';
import { createExpenseStore, type ExpenseStore } from './database/expenses.js';
import { withTimeout } from './utils/async.js';
import { parseEnv } from './utils/env.js';
import { safeErrorMessage } from './utils/errors.js';

const ASK_TIMEOUT_MS = 60_000;

const senderSchema = z.object({ from: z.object({ id: z.number().int() }) });
const updateSchema = z.object({
  update_id: z.number().int(),
  message: senderSchema.optional(),
  callback_query: senderSchema.optional(),
});

/**
 * The password Telegram sends with every webhook request.
 * It's made from the bot token, so it doesn't need its own setting.
 */
export function webhookSecret(botToken: string): string {
  return createHmac('sha256', botToken).update('trackam-webhook').digest('hex');
}

function isSame(actual: string, expected: string): boolean {
  const [a, b] = [Buffer.from(actual), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The app name shows that a reply came from Trackam, not from a Vercel login page. */
function reply(status: number, result: string): Response {
  return Response.json(
    { app: 'trackam', result },
    { status, headers: { 'Cache-Control': 'no-store' } },
  );
}

export interface Services {
  botToken: string;
  allowedUserIds: ReadonlySet<number>;
  bot: Telegraf;
  store: ExpenseStore;
  claimUpdate(updateId: number): Promise<boolean>;
  findImportKeyOwner(key: string): Promise<number | null>;
  /** Only set in tests. */
  now?: () => Date;
}

export function createHandlers(services: Services) {
  const { allowedUserIds, bot, store } = services;
  const secret = webhookSecret(services.botToken);
  const sent = new Set<number>();

  return {
    /** POST receives Telegram messages. GET checks that everything is set up. */
    async telegram(request: Request): Promise<Response> {
      const given = request.headers.get('x-telegram-bot-api-secret-token') ?? '';
      if (!isSame(given, secret)) return reply(401, 'unauthorized');

      if (request.method === 'GET') {
        const [userId] = allowedUserIds;
        if (userId === undefined) return reply(500, 'ALLOWED_TELEGRAM_USER_IDS is empty');
        await store.needingCategory(userId, { limit: 1 });
        await services.claimUpdate(0); // Not a real update. This checks the SQL was run.
        return reply(200, 'ready');
      }
      if (request.method !== 'POST') return reply(405, 'method not allowed');

      const body: unknown = await request.json().catch(() => null);
      const update = updateSchema.safeParse(body);
      if (!update.success) return reply(200, 'ignored');
      const sender = (update.data.message ?? update.data.callback_query)?.from.id;
      if (sender === undefined || !allowedUserIds.has(sender)) return reply(200, 'ignored');

      // If this fails, nothing has been changed yet, so it's safe for Telegram to try again.
      if (!(await services.claimUpdate(update.data.update_id))) return reply(200, 'repeated');
      await bot.handleUpdate(body as Update);
      return reply(200, 'done');
    },

    /** The Gmail script calls this regularly, for bank questions and daily messages. */
    async ask(request: Request): Promise<Response> {
      if (request.method !== 'POST') return reply(405, 'method not allowed');
      const key = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
      const userId = key ? await services.findImportKeyOwner(key) : null;
      if (userId === null || !allowedUserIds.has(userId)) return reply(401, 'unauthorized');

      // A problem with one doesn't stop the other.
      const userIds = new Set([userId]);
      const now = services.now?.() ?? new Date();
      const work = Promise.allSettled([
        askNewQuestions(bot.telegram, store, userIds, sent),
        sendDailyReports(bot.telegram, store, userIds, now),
      ]);
      const failed = (await withTimeout(work, ASK_TIMEOUT_MS)).find(
        (result) => result.status === 'rejected',
      );
      if (failed) throw failed.reason;
      return reply(200, 'done');
    },
  };
}

type Handlers = ReturnType<typeof createHandlers>;
let handlers: Handlers | undefined;

function getHandlers(): Handlers {
  if (!handlers) {
    const env = parseEnv(process.env);
    const db = createDatabase(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
    const store = createExpenseStore(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
    handlers = createHandlers({
      botToken: env.TELEGRAM_BOT_TOKEN,
      allowedUserIds: env.ALLOWED_TELEGRAM_USER_IDS,
      bot: createBot(env.TELEGRAM_BOT_TOKEN, env.ALLOWED_TELEGRAM_USER_IDS, store),
      store,
      claimUpdate: (updateId) => claimUpdate(db, updateId),
      findImportKeyOwner: (key) => findImportKeyOwner(db, key),
    });
  }
  return handlers;
}

/** Runs a handler for Vercel. Error details only go to the private log. */
export async function run(name: keyof Handlers, request: Request): Promise<Response> {
  try {
    return await getHandlers()[name](request);
  } catch (error) {
    console.error(`The ${name} request failed:`, safeErrorMessage(error));
    return reply(500, 'failed - check the Vercel logs');
  }
}
