// Connects Telegram to the bot on Vercel, or disconnects it.
//   npm run webhook -- status
//   npm run webhook -- set https://your-project.vercel.app
//   npm run webhook -- remove
import { config } from 'dotenv';
import { Telegram } from 'telegraf';
import { z } from 'zod';
import { setCommandMenu } from './bot/commandMenu.js';
import { parseEnv } from './utils/env.js';
import { safeErrorMessage } from './utils/errors.js';
import { webhookSecret } from './vercel.js';

const CHECK_TIMEOUT_MS = 60_000;
const replySchema = z.object({ app: z.literal('trackam'), result: z.string() });

/** Makes sure Telegram can reach the bot, and that its settings and database work. */
async function checkHostedBot(url: string, secret: string): Promise<void> {
  const response = await fetch(url, {
    headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
    redirect: 'manual',
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });
  const body = replySchema.safeParse(await response.json().catch(() => null));
  if (!body.success) {
    throw new Error(
      `Trackam did not answer at that address (HTTP ${response.status}). Use your main production address, and check that Vercel's Deployment Protection doesn't block it.`,
    );
  }
  if (response.status === 401) {
    throw new Error('TELEGRAM_BOT_TOKEN on Vercel is different from the one in .env.');
  }
  if (response.status !== 200) {
    throw new Error(
      `The bot on Vercel isn't ready: ${body.data.result}. Check its environment variables, and that you ran 003_vercel.sql.`,
    );
  }
}

async function main(): Promise<void> {
  config({ quiet: true });
  const { TELEGRAM_BOT_TOKEN: token, ALLOWED_TELEGRAM_USER_IDS: userIds } = parseEnv(process.env);
  const telegram = new Telegram(token);
  const [action, address = ''] = process.argv.slice(2);

  if (action === 'status') {
    const info = await telegram.getWebhookInfo();
    console.log(info.url ? `Connected to ${info.url}` : 'Not connected to a hosted bot.');
    console.log(`Messages waiting: ${info.pending_update_count}`);
    if (info.last_error_message) {
      const when = new Date((info.last_error_date ?? 0) * 1000).toLocaleString();
      console.log(`Last error (${when}): ${info.last_error_message}`);
    }
  } else if (action === 'set') {
    if (!/^https:\/\/[a-z0-9.-]+\/?$/.test(address)) {
      throw new Error('Use: npm run webhook -- set https://your-project.vercel.app');
    }
    const url = new URL('/api/telegram', address).href;
    const secret = webhookSecret(token);
    await checkHostedBot(url, secret);
    await telegram.setWebhook(url, {
      secret_token: secret,
      allowed_updates: ['message', 'callback_query'],
      max_connections: 1, // Keeps messages such as /add and /undo in order.
    });
    await setCommandMenu(telegram, userIds);
    console.log(`Telegram is now connected to ${url}`);
  } else if (action === 'remove') {
    await telegram.deleteWebhook();
    console.log('Disconnected. You can run the bot on this computer with npm run dev.');
  } else {
    throw new Error('Use: npm run webhook -- status, set <address> or remove');
  }
}

main().catch((error: unknown) => {
  console.error(safeErrorMessage(error));
  process.exitCode = 1;
});
