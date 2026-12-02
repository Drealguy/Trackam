import type { Telegraf } from 'telegraf';
import { registerBankQuestions } from '../bot/bankQuestions.js';
import type { ExpenseStore, Kind } from '../database/expenses.js';
import { parseAddInput } from '../services/addInput.js';
import { getInsights } from '../services/insights.js';
import {
  describeExpense,
  HELP_TEXT,
  openingMessage,
  recentMessage,
  statsMessage,
  totalsMessage,
} from '../services/messages.js';
import { formatLagosMonth, lagosDay, lagosMonth, lagosMonthKey } from '../utils/dates.js';
import { formatMoney, parseMoney } from '../utils/money.js';

const RECENT_LIMIT = 10;

/** When the message was sent, which may be earlier if the bot was offline. */
function sentAt(message: { date: number }): Date {
  return new Date(message.date * 1000);
}

export function registerCommands(bot: Telegraf, store: ExpenseStore): void {
  bot.command(['start', 'help'], (ctx) => ctx.reply(HELP_TEXT));

  const kinds: [command: string, kind: Kind][] = [
    ['add', 'expense'],
    ['income', 'income'],
  ];
  for (const [command, kind] of kinds) {
    bot.command(command, async (ctx) => {
      const input = parseAddInput(ctx.payload, kind);
      if (!input.ok) return ctx.reply(input.message);

      const entry = { ...input.value, kind };
      const saved = await store.add({
        ...entry,
        userId: ctx.from.id,
        messageId: ctx.message.message_id,
        createdAt: sentAt(ctx.message),
      });
      return ctx.reply(saved ? `Saved: ${describeExpense(entry)}` : 'That was already saved.');
    });
  }

  bot.command('opening', async (ctx) => {
    const at = sentAt(ctx.message);
    const text = ctx.payload.trim();
    if (!text) {
      const openings = await store.openings(ctx.from.id, lagosMonthKey(at));
      return ctx.reply(openingMessage(formatLagosMonth(at), openings));
    }
    // You can start a month with nothing, so zero is allowed here.
    const opening = parseMoney(text, { allowZero: true });
    if (!opening) {
      return ctx.reply(
        'Use: /opening amount\nExample: /opening 50000\nFor dollars: /opening $20\nThe amount can be from 0 to 1 billion.',
      );
    }
    await store.setOpening(ctx.from.id, lagosMonthKey(at), opening);
    return ctx.reply(`Opening balance for ${formatLagosMonth(at)} set to ${formatMoney(opening)}`);
  });

  bot.command('stats', async (ctx) => {
    const period = ctx.payload.trim().toLowerCase();
    if (period && period !== 'today' && period !== 'month') {
      return ctx.reply('Use /stats for this month, or /stats today.');
    }
    const at = sentAt(ctx.message);
    const isToday = period === 'today';
    const range = isToday ? lagosDay(at) : lagosMonth(at);
    const [income, expenses, entries, openings] = await Promise.all([
      store.totals(ctx.from.id, range, 'income'),
      store.totals(ctx.from.id, range, 'expense'),
      store.entries(ctx.from.id, range),
      // The opening balance is for the whole month, so it isn't part of today's stats.
      isToday ? [] : store.openings(ctx.from.id, lagosMonthKey(at)),
    ]);
    return ctx.reply(
      statsMessage({
        title: isToday ? 'Today' : 'This month',
        income,
        expenses,
        openings,
        entries,
        showDates: !isToday,
      }),
    );
  });

  bot.command('today', async (ctx) => {
    const totals = await store.totals(ctx.from.id, lagosDay(sentAt(ctx.message)), 'expense');
    return ctx.reply(totalsMessage('Today', totals, false));
  });

  bot.command('month', async (ctx) => {
    const totals = await store.totals(ctx.from.id, lagosMonth(sentAt(ctx.message)), 'expense');
    return ctx.reply(totalsMessage('This month', totals, true));
  });

  bot.command('insights', async (ctx) => {
    const period = ctx.payload.trim().toLowerCase();
    if (period && period !== 'week') {
      return ctx.reply('Use /insights for the last 30 days, or /insights week for the last 7.');
    }
    const days = period === 'week' ? 7 : 30;
    return ctx.reply(await getInsights(store, ctx.from.id, sentAt(ctx.message), days));
  });

  bot.command('recent', async (ctx) =>
    ctx.reply(recentMessage(await store.recent(ctx.from.id, RECENT_LIMIT))),
  );

  bot.command('undo', async (ctx) => {
    const removed = await store.removeLatest(ctx.from.id);
    return ctx.reply(
      removed ? `Deleted: ${describeExpense(removed)}` : 'There is nothing to delete.',
    );
  });

  registerBankQuestions(bot, store);

  bot.on('message', (ctx) =>
    ctx.reply("I don't understand that. Send /help to see what I can do."),
  );
}
