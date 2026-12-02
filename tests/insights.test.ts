import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Telegram } from 'telegraf';
import { sendDailyReports } from '../src/bot/dailyReports.js';
import type { Expense } from '../src/database/expenses.js';
import { getInsights, insightRanges, insightsMessage } from '../src/services/insights.js';
import { lagosWeekday } from '../src/utils/dates.js';
import { fakeStore } from './fakeStore.js';

// Made-up values. These tests never contact Telegram or Supabase.
const OWNER = 42;
const STRANGER = 99;
const telegram = new Telegram(`123456:${'x'.repeat(35)}`);

let messages: { chat_id: number; text: string }[] = [];
Telegram.prototype.callApi = async function (_method: string, payload: unknown) {
  messages.push(payload as (typeof messages)[number]);
  return {} as never;
};
beforeEach(() => {
  messages = [];
});

/** A time in Nigeria, such as lagos('2026-12-02 07:00'). */
const lagos = (time: string) => new Date(`${time.replace(' ', 'T')}:00+01:00`);

let nextId = 1;
function spend(
  time: string,
  naira: number,
  category = 'food',
  note: string | null = null,
): Expense {
  return {
    id: nextId++,
    kind: 'expense',
    amountMinor: naira * 100,
    currency: 'NGN',
    category,
    note,
    createdAt: lagos(time),
  };
}

function setUp() {
  const { store, addBank } = fakeStore();
  const add = (
    time: string,
    naira: number,
    changes: { category?: string; kind?: 'expense' | 'income'; userId?: number } = {},
  ) =>
    addBank(changes.userId ?? OWNER, {
      kind: changes.kind ?? 'expense',
      amountMinor: naira * 100,
      category: changes.category ?? 'food',
      note: null,
      createdAt: lagos(time),
      bank: false,
      needsCategory: false,
    });
  return { store, add };
}

test('uses Nigerian weekdays', () => {
  // 2026-12-06 is a Sunday. 23:30 UTC on Saturday is already Sunday in Nigeria.
  assert.equal(lagosWeekday(new Date('2026-12-05T23:30:00Z')), 0);
  assert.equal(lagosWeekday(lagos('2026-12-02 12:00')), 3);
});

test('periods are whole Nigerian days, including today', () => {
  const { current, previous } = insightRanges(lagos('2026-12-06 21:00'), 7);
  assert.deepEqual(current, { start: lagos('2026-11-30 00:00'), end: lagos('2026-12-07 00:00') });
  assert.deepEqual(previous, { start: lagos('2026-11-23 00:00'), end: lagos('2026-11-30 00:00') });
});

test('shows categories, times of day, weekdays and big spends', () => {
  const text = insightsMessage({
    title: 'Test',
    days: 30,
    current: [
      spend('2026-12-02 08:00', 5_000, 'food'), // Wednesday morning
      spend('2026-12-02 09:30', 3_000, 'transport'), // Wednesday morning
      spend('2026-12-05 14:00', 20_000, 'rent', 'MR LANDLORD'), // Saturday afternoon
      spend('2026-12-05 19:00', 2_000, 'food'), // Saturday evening
      spend('2026-12-06 02:00', 15_000, 'fun'), // Sunday late night
    ],
    previous: [
      spend('2026-11-01 08:00', 20_000, 'food'),
      spend('2026-11-02 08:00', 10_000, 'rent'),
    ],
  });
  const expected = [
    'NAIRA',
    'Spent: ₦45,000 in 5 expenses',
    "That's 50% more than the 30 days before (₦30,000).",
    '',
    'Where it went',
    '- rent: ₦20,000 (44%, up ₦10,000)',
    '- fun: ₦15,000 (33%, new)',
    '- food: ₦7,000 (16%, down ₦13,000)',
    '- transport: ₦3,000 (7%, new)',
    'Top category: rent',
    '',
    'When you spend',
    '- Morning (5 AM–12 PM): ₦8,000 (18%)',
    '- Afternoon (12–5 PM): ₦20,000 (44%)',
    '- Evening (5–9 PM): ₦2,000 (4%)',
    '- Late night (9 PM–5 AM): ₦15,000 (33%)',
    'You spend the most in the afternoon.',
    '',
    'By day of the week',
    '- Wednesday: ₦8,000 (18%)',
    '- Saturday: ₦22,000 (49%)',
    '- Sunday: ₦15,000 (33%)',
    'Saturday is your most expensive day.',
    '',
    'Big spends (₦15,000 or more): 2, ₦35,000 in total (78%)',
    '   • ₦20,000 - rent (MR LANDLORD), 5 Dec, 2:00 pm',
    '   • ₦15,000 - fun, 6 Dec, 2:00 am',
  ].join('\n');
  assert.equal(text, `Test\n\n${expected}`);
});

test('shows the biggest spend when none are big, and handles no history', () => {
  const text = insightsMessage({
    title: 'Test',
    days: 7,
    current: [spend('2026-12-02 08:00', 500), spend('2026-12-02 10:00', 1_200, 'data')],
    previous: [],
  });
  assert.match(text, /nothing to compare with yet/);
  assert.match(text, /\n- data: ₦1,200 \(71%\)\n/);
  assert.match(text, /Big spends \(₦15,000 or more\): none\nBiggest single spend: ₦1,200 - data, /);
  assert.match(text, /Wednesday was your most expensive day\./);
});

test('keeps naira and dollars apart and points to /pending', () => {
  const dollars = { ...spend('2026-12-02 08:00', 0), amountMinor: 2_500, currency: 'USD' as const };
  const text = insightsMessage({
    title: 'Test',
    days: 30,
    current: [spend('2026-12-02 08:00', 1_000, 'uncategorized'), dollars],
    previous: [],
  });
  assert.match(text, /NAIRA\nSpent: ₦1,000 in 1 expense\n/);
  assert.match(text, /DOLLARS\nSpent: \$25 in 1 expense\n/);
  assert.match(text, /Big spends \(\$20 or more\): 1, \$25 in total \(100%\)/);
  assert.match(text, /1 bank transfer still needs a category\. Send \/pending to choose\.$/);
});

test('always fits in one Telegram message', () => {
  const current = Array.from({ length: 300 }, (_, i) =>
    spend('2026-12-02 08:00', 20_000 + i, `category${i}`, 'A VERY LONG RECIPIENT NAME '.repeat(5)),
  );
  const usd = current.map((entry) => ({ ...entry, currency: 'USD' as const }));
  const text = insightsMessage({
    title: 'Test',
    days: 30,
    current: [...current, ...usd],
    previous: current,
  });
  assert.ok(text.length <= 4096, String(text.length));
  assert.match(text, /other categories/);
  assert.match(text, /and \d+ more/);
});

test("only counts the user's own money out, in the period", async () => {
  const { store, add } = setUp();
  add('2026-12-02 08:00', 1_000);
  add('2026-11-03 08:00', 2_000); // First day of the 30
  add('2026-11-02 23:59', 4_000); // The 30 days before
  add('2026-12-02 09:00', 50_000, { kind: 'income' });
  add('2026-12-02 09:00', 70_000, { userId: STRANGER });
  const text = await getInsights(store, OWNER, lagos('2026-12-02 12:00'), 30);
  assert.match(text, /^Last 30 days: 3 Nov – 2 Dec\n\nNAIRA\nSpent: ₦3,000 in 2 expenses\n/);
  assert.match(text, /25% less than the 30 days before \(₦4,000\)/);
});

test('/insights with nothing saved', async () => {
  const { store } = setUp();
  const text = await getInsights(store, OWNER, lagos('2026-12-02 12:00'), 7);
  assert.equal(
    text,
    'Your week: 26 Nov – 2 Dec\n\nNothing spent yet. Add an expense with /add 2500 food lunch',
  );
});

test('sends the weekly message once, on Sunday evening only', async () => {
  const { store, add } = setUp();
  add('2026-12-01 08:00', 1_000);
  const run = (time: string) => sendDailyReports(telegram, store, new Set([OWNER]), lagos(time));

  await run('2026-12-05 21:00'); // Saturday
  await run('2026-12-06 20:59'); // Sunday, too early
  assert.equal(messages.length, 0);

  await Promise.all([run('2026-12-06 21:00'), run('2026-12-06 21:00')]);
  await run('2026-12-06 22:30');
  assert.equal(messages.length, 1);
  assert.match(messages[0]?.text ?? '', /^Your week: 30 Nov – 6 Dec\n\nNAIRA\nSpent: ₦1,000/);

  // The night message still comes afterwards.
  await run('2026-12-06 23:00');
  assert.equal(messages.length, 2);
  assert.match(messages[1]?.text ?? '', /^Your day: 6 Dec/);
});
