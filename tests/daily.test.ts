import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Telegram } from 'telegraf';
import { sendDailyReports } from '../src/bot/dailyReports.js';
import type { Kind } from '../src/database/expenses.js';
import { getStartingBalances } from '../src/services/balances.js';
import { lagosDayKey, lagosHour } from '../src/utils/dates.js';
import { fakeStore } from './fakeStore.js';

// Made-up values. These tests never contact Telegram or Supabase.
const OWNER = 42;
const STRANGER = 99;
const OWNERS = new Set([OWNER]);
const telegram = new Telegram(`123456:${'x'.repeat(35)}`);

let messages: { chat_id: number; text: string }[] = [];
let failing = false;
Telegram.prototype.callApi = async function (_method: string, payload: unknown) {
  if (failing) throw new Error('example Telegram failure');
  messages.push(payload as (typeof messages)[number]);
  return {} as never;
};
beforeEach(() => {
  messages = [];
  failing = false;
});

/** A time in Nigeria, such as lagos('2026-12-02 07:00'). */
const lagos = (time: string) => new Date(`${time.replace(' ', 'T')}:00+01:00`);

function setUp() {
  const { store, addBank } = fakeStore();
  const add = (kind: Kind, time: string, amountMinor: number, userId = OWNER) =>
    addBank(userId, {
      kind,
      amountMinor,
      category: kind === 'income' ? 'gift' : 'food',
      createdAt: lagos(time),
      bank: false,
      needsCategory: false,
    });
  const run = (time: string) => sendDailyReports(telegram, store, OWNERS, lagos(time));
  return { store, add, run };
}

test('uses Nigerian days and hours', () => {
  assert.equal(lagosDayKey(new Date('2026-12-01T22:59:59Z')), '2026-12-01');
  assert.equal(lagosDayKey(new Date('2026-12-01T23:00:00Z')), '2026-12-02');
  assert.equal(lagosHour(new Date('2026-12-01T22:00:00Z')), 23);
  assert.equal(lagosHour(new Date('2026-12-01T23:00:00Z')), 0);
});

test('only sends messages at the right times', async () => {
  const times = {
    '00:00': 0,
    '06:59': 0,
    '07:00': 1,
    '11:59': 1,
    '12:00': 0,
    '22:59': 0,
    '23:00': 1,
    '23:59': 1,
  };
  for (const [time, count] of Object.entries(times)) {
    messages = [];
    await setUp().run(`2026-12-02 ${time}`);
    assert.equal(messages.length, count, time);
  }
});

test('sends each message once a day, even if checks overlap', async () => {
  const { run } = setUp();
  await Promise.all([run('2026-12-02 07:00'), run('2026-12-02 07:00')]);
  await run('2026-12-02 07:05');
  await run('2026-12-02 23:00');
  await run('2026-12-02 23:05');
  await run('2026-12-03 07:00');
  assert.equal(messages.length, 3);
  assert.ok(messages.every((message) => message.chat_id === OWNER));
});

test('tries again if Telegram fails', async () => {
  const { run } = setUp();
  failing = true;
  await assert.rejects(run('2026-12-02 07:00'), /example Telegram failure/);
  failing = false;
  await run('2026-12-02 07:05');
  assert.equal(messages.length, 1);
});

test('the morning message uses everything before today', async () => {
  const { store, add, run } = setUp();
  await store.setOpening(OWNER, '2026-12-01', { amountMinor: 5_000_000, currency: 'NGN' });
  add('income', '2026-12-01 00:00', 1_000_000);
  add('expense', '2026-12-01 23:59', 250_050);
  // These must not be included.
  add('expense', '2026-11-30 23:59', 999);
  add('expense', '2026-12-02 00:00', 999);
  add('expense', '2026-12-01 12:00', 999, STRANGER);
  await run('2026-12-02 07:00');
  assert.match(messages[0]?.text ?? '', /^Good morning! 2 Dec\n\nYou're starting today with:\n/);
  assert.match(messages[0]?.text ?? '', /\n₦57,499\.50\n/);
  assert.doesNotMatch(messages[0]?.text ?? '', /\/opening|\$/);
});

test("the night message shows the day's full breakdown", async () => {
  const { store, add, run } = setUp();
  await store.setOpening(OWNER, '2026-12-01', { amountMinor: 5_000_000, currency: 'NGN' });
  add('expense', '2026-12-01 12:00', 1_000_000);
  add('income', '2026-12-02 09:00', 500_000);
  add('expense', '2026-12-02 22:00', 200_000);
  await run('2026-12-02 23:00');
  assert.equal(
    messages[0]?.text,
    [
      'Your day: 2 Dec',
      '',
      'NAIRA',
      'Opening balance: ₦40,000',
      '',
      'Money in: ₦5,000',
      '- gift: ₦5,000',
      '   • ₦5,000 - EXAMPLE SHOP',
      '',
      'Money out: ₦2,000',
      '- food: ₦2,000',
      '   • ₦2,000 - EXAMPLE SHOP',
      '',
      'Difference: +₦3,000',
      'Expected balance: ₦43,000',
    ].join('\n'),
  );
});

test('the morning balance matches the previous night', async () => {
  const { store, add, run } = setUp();
  await store.setOpening(OWNER, '2026-12-01', { amountMinor: 100_000, currency: 'NGN' });
  add('expense', '2026-12-01 10:00', 150_000);
  await run('2026-12-01 23:00');
  await run('2026-12-02 07:00');
  assert.match(messages[0]?.text ?? '', /Expected balance: -₦500$/);
  assert.match(messages[1]?.text ?? '', /\n-₦500\n/);
  // A negative balance must also show correctly at the start of the day.
  await run('2026-12-02 23:00');
  assert.match(messages[2]?.text ?? '', /Opening balance: -₦500\n/);
});

test('carries on from last month until a new opening balance is set', async () => {
  const { store, add, run } = setUp();
  await store.setOpening(OWNER, '2026-12-01', { amountMinor: 5_000_000, currency: 'NGN' });
  add('expense', '2026-12-31 23:59', 1_000_000);
  add('expense', '2027-01-01 12:00', 500_000);

  await run('2027-01-01 07:00');
  assert.match(messages[0]?.text ?? '', /\n₦40,000\n/);
  assert.match(messages[0]?.text ?? '', /January 2027.*\/opening 50000/s);
  await run('2027-01-01 23:00');
  assert.match(messages[1]?.text ?? '', /Expected balance: ₦35,000\n\n.*\/opening/s);
  await run('2027-01-02 07:00');
  assert.match(messages[2]?.text ?? '', /\n₦35,000\n/);

  // The real balance replaces the estimate.
  await store.setOpening(OWNER, '2027-01-01', { amountMinor: 3_900_000, currency: 'NGN' });
  assert.deepEqual(await getStartingBalances(store, OWNER, lagos('2027-01-02 08:00')), [
    { currency: 'NGN', amountMinor: 3_400_000, carriedOver: false },
  ]);
});

test('explains what to do without an opening balance', async () => {
  const { run } = setUp();
  await run('2026-12-02 07:00');
  assert.match(messages[0]?.text ?? '', /can't work out.*\/opening 50000/s);
  await run('2026-12-02 23:00');
  assert.equal(messages[1]?.text, 'Your day: 2 Dec: nothing saved yet.');
});
