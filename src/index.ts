import { config } from 'dotenv';
import { startBankQuestions } from './bot/bankQuestions.js';
import { setCommandMenu } from './bot/commandMenu.js';
import { sendDailyReports } from './bot/dailyReports.js';
import { createBot } from './bot/index.js';
import { createExpenseStore } from './database/expenses.js';
import { repeat } from './utils/async.js';
import { parseEnv } from './utils/env.js';
import { safeErrorMessage } from './utils/errors.js';

const REPORT_CHECK = { intervalMs: 60_000, timeoutMs: 60_000 };

async function main(): Promise<void> {
  config({ quiet: true });
  const env = parseEnv(process.env);
  const userIds = env.ALLOWED_TELEGRAM_USER_IDS;
  const store = createExpenseStore(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
  const bot = createBot(env.TELEGRAM_BOT_TOKEN, userIds, store);

  let running = false;
  let stopBankQuestions = () => {};
  let stopDailyReports = () => {};
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      if (running) bot.stop(signal);
      else process.exit(0);
    });
  }

  // Starting here would disconnect the hosted bot, so stop instead.
  if ((await bot.telegram.getWebhookInfo()).url) {
    throw new Error(
      'Trackam is already running on Vercel. To run it here instead, first run: npm run webhook -- remove',
    );
  }

  await bot.launch({ allowedUpdates: ['message', 'callback_query'] }, () => {
    running = true;
    void setCommandMenu(bot.telegram, userIds);
    stopBankQuestions = startBankQuestions(bot.telegram, store, userIds);
    stopDailyReports = repeat(() => sendDailyReports(bot.telegram, store, userIds, new Date()), {
      ...REPORT_CHECK,
      onError: (error) => console.error('Could not send a daily message:', safeErrorMessage(error)),
    });
    console.log('Trackam is running. Press Ctrl+C to stop.');
    if (userIds.size === 0) {
      console.log('Setup mode: message the bot on Telegram to get your Telegram ID.');
    }
  });

  // The bot has stopped, so stop its regular checks too.
  stopBankQuestions();
  stopDailyReports();
}

main().catch((error: unknown) => {
  console.error(safeErrorMessage(error));
  process.exit(1);
});
