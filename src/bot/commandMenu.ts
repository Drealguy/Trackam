import type { Telegram } from 'telegraf';
import { safeErrorMessage } from '../utils/errors.js';

/** Telegram shows these when you type "/". Add new commands here too. */
export const COMMAND_MENU = [
  { command: 'add', description: 'Add an expense. Example: /add 2500 food lunch' },
  { command: 'income', description: 'Add money received. Example: /income 50000 salary' },
  { command: 'opening', description: "Set this month's opening balance. Example: /opening 50000" },
  { command: 'stats', description: 'Money in, money out and what should be left this month' },
  { command: 'today', description: "See today's spending" },
  { command: 'month', description: "See this month's spending by category" },
  {
    command: 'insights',
    description: 'Spending patterns for the last 30 days. Use /insights week for 7 days',
  },
  { command: 'recent', description: 'See your last 10 entries' },
  { command: 'pending', description: 'Choose categories for bank expenses' },
  { command: 'undo', description: 'Delete your latest entry by date, money in or out' },
  { command: 'help', description: 'See all commands and examples' },
];

/** Only approved users see the menu. The bot still works if this fails. */
export async function setCommandMenu(
  telegram: Telegram,
  userIds: ReadonlySet<number>,
): Promise<void> {
  for (const userId of userIds) {
    try {
      await telegram.setMyCommands(COMMAND_MENU, { scope: { type: 'chat', chat_id: userId } });
    } catch (error) {
      console.error('Could not update the command menu:', safeErrorMessage(error));
    }
  }
}
