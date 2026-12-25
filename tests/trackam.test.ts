import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Telegram } from 'telegraf';
import type { Update } from 'telegraf/types';
import { createBot } from '../src/bot/index.js';
import type { ExpenseStore } from '../src/database/expenses.js';
import { parseAddInput, parseCategory } from '../src/services/addInput.js';
import { statsMessage, totalsMessage } from '../src/services/messages.js';
import { createQueue } from '../src/utils/async.js';
import { lagosDay, lagosMonth, lagosMonthKey } from '../src/utils/dates.js';
import { parseEnv } from '../src/utils/env.js';
import { safeErrorMessage } from '../src/utils/errors.js';
import { formatMoney, parseMoney } from '../src/utils/money.js';
import { fakeStore } from './fakeStore.js';

// Made-up values. These tests never contact Telegram or Supabase.
const FAKE_TOKEN = `123456:${'x'.repeat(35)}`;
const OWNER = 42;
const STRANGER = 99;

let replies: string[] = [];
Telegram.prototype.callApi = async function (method: string, payload: unknown) {
  assert.equal(method, 'sendMessage');
  replies.push((payload as { text: string }).text);
  return {} as never;
};
beforeEach(() => {
  replies = [];
});

function makeBot(store: ExpenseStore, allowed: number[] = [OWNER]) {
  const bot = createBot(FAKE_TOKEN, new Set(allowed), store);
  bot.botInfo = {
    id: 1,
    is_bot: true,
    first_name: 'Trackam',
    username: 'test_bot',
    can_join_groups: false,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
  };
  let nextId = 1;
  return (text: string, options: { from?: number; group?: boolean; messageId?: number } = {}) => {
    const from = options.from ?? OWNER;
    const id = nextId++;
    const command = /^\/\w+/.exec(text)?.[0];
    return bot.handleUpdate({
      update_id: id,
      message: {
        message_id: options.messageId ?? id,
        date: Date.UTC(2026, 11, 1, 12) / 1000,
        from: { id: from, is_bot: false, first_name: 'Test' },
        chat: options.group
          ? { id: -5, type: 'group', title: 'Group' }
          : { id: from, type: 'private', first_name: 'Test' },
        text,
        ...(command && {
          entities: [{ type: 'bot_command', offset: 0, length: command.length }],
        }),
      },
    } as Update);
  };
}

test('reads and formats amounts exactly', () => {
  const valid = [
    ['2500', 250_000, 'NGN', '₦2,500'],
    ['₦2,500.5', 250_050, 'NGN', '₦2,500.50'],
    ['$20', 2_000, 'USD', '$20'],
    ['$19.99', 1_999, 'USD', '$19.99'],
    ['0.01', 1, 'NGN', '₦0.01'],
    ['1000000000', 100_000_000_000, 'NGN', '₦1,000,000,000'],
  ] as const;
  for (const [input, amountMinor, currency, formatted] of valid) {
    assert.deepEqual(parseMoney(input), { amountMinor, currency });
    assert.equal(formatMoney({ amountMinor, currency }), formatted);
  }
});

test('rejects invalid amounts', () => {
  const invalid = ['', '0', '0.00', '-5', '1.234', '25,00', '1e5', 'abc', '$', '1000000000.01'];
  for (const input of invalid) assert.equal(parseMoney(input), null, input);
});

test('reads /add details', () => {
  assert.deepEqual(parseAddInput('$20 Software  web hosting'), {
    ok: true,
    value: { amountMinor: 2_000, currency: 'USD', category: 'software', note: 'web hosting' },
  });
  const withoutNote = parseAddInput('2500 food');
  assert.ok(withoutNote.ok);
  assert.equal(withoutNote.value.note, null);
  const invalid = ['', '2500', 'food 2500', `5 ${'x'.repeat(31)}`, `5 food ${'x'.repeat(201)}`];
  for (const input of invalid) assert.equal(parseAddInput(input).ok, false, input);
});

test('enforces parseAddInput length, casing, and empty-note boundaries', () => {
  const maxCategory = 'C'.repeat(30);
  const maxCategoryResult = parseAddInput(`500 ${maxCategory} lunch`);
  assert.deepEqual(maxCategoryResult, {
    ok: true,
    value: { amountMinor: 50_000, currency: 'NGN', category: 'c'.repeat(30), note: 'lunch' },
  });

  const overCategory = parseAddInput(`500 ${'c'.repeat(31)} lunch`);
  assert.equal(overCategory.ok, false);
  if (!overCategory.ok) assert.match(overCategory.message, /category to 30 characters/);

  const overSource = parseAddInput(`500 ${'s'.repeat(31)} bonus`, 'income');
  assert.equal(overSource.ok, false);
  if (!overSource.ok) assert.match(overSource.message, /source to 30 characters/);

  const maxNote = 'n'.repeat(200);
  const maxNoteResult = parseAddInput(`1200 Groceries ${maxNote}`);
  assert.deepEqual(maxNoteResult, {
    ok: true,
    value: { amountMinor: 120_000, currency: 'NGN', category: 'groceries', note: maxNote },
  });

  const overNote = parseAddInput(`1200 Groceries ${'n'.repeat(201)}`);
  assert.equal(overNote.ok, false);
  if (!overNote.ok) assert.match(overNote.message, /note to 200 characters/);

  const trailingSpaces = parseAddInput('  750   MiXeD_CaSe   ');
  assert.deepEqual(trailingSpaces, {
    ok: true,
    value: { amountMinor: 75_000, currency: 'NGN', category: 'mixed_case', note: null },
  });
});

test('validates parseCategory boundaries and rejects whitespace', () => {
  assert.equal(parseCategory('Food'), 'food');
  assert.equal(parseCategory('  TrAnSpOrT  '), 'transport');
  assert.equal(parseCategory('A'.repeat(30)), 'a'.repeat(30));

  for (const invalid of ['', '   ', '\t\n', 'fast food', 'a\tb', 'a'.repeat(31)]) {
    assert.equal(parseCategory(invalid), null, JSON.stringify(invalid));
  }
});

test('uses Nigerian days and months', () => {
  // 23:30 UTC on 31 December is 00:30 on 1 January in Lagos.
  const at = new Date('2026-12-31T23:30:00Z');
  assert.deepEqual(lagosDay(at), {
    start: new Date('2026-12-31T23:00:00Z'),
    end: new Date('2027-01-01T23:00:00Z'),
  });
  assert.deepEqual(lagosMonth(at), {
    start: new Date('2026-12-31T23:00:00Z'),
    end: new Date('2027-01-31T23:00:00Z'),
  });
});

test('checks settings without revealing their values', () => {
  const valid = {
    TELEGRAM_BOT_TOKEN: FAKE_TOKEN,
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SECRET_KEY: 'sb_secret_example',
  };
  assert.equal(parseEnv(valid).ALLOWED_TELEGRAM_USER_IDS.size, 0);
  const env = parseEnv({ ...valid, ALLOWED_TELEGRAM_USER_IDS: '42, 99' });
  assert.deepEqual([...env.ALLOWED_TELEGRAM_USER_IDS], [42, 99]);
  assert.throws(() => parseEnv({ ...valid, ALLOWED_TELEGRAM_USER_IDS: '@me' }));
  assert.throws(
    () => parseEnv({ ...valid, SUPABASE_SECRET_KEY: 'private-value' }),
    (error: Error) =>
      error.message.includes('SUPABASE_SECRET_KEY') && !error.message.includes('private-value'),
  );
});

test('removes secrets from error messages', () => {
  const message = safeErrorMessage(new Error(`/bot${FAKE_TOKEN}/getMe sb_secret_example`));
  assert.equal(message, '/bot[REDACTED]/getMe [REDACTED]');
});

test('the queue continues after failed and stuck tasks', async () => {
  const enqueue = createQueue(20);
  const results = await Promise.allSettled([
    enqueue(() => Promise.reject(new Error('failed'))),
    enqueue(() => new Promise(() => {})),
    enqueue(async () => 'done'),
  ]);
  assert.deepEqual(
    results.map((result) => result.status),
    ['rejected', 'rejected', 'fulfilled'],
  );
});

test('long monthly summaries fit in one Telegram message', () => {
  const totals = (['NGN', 'USD'] as const).flatMap((currency) =>
    Array.from({ length: 100 }, (_, i) => ({
      currency,
      category: String(i).padEnd(30, 'x'),
      amountMinor: 100_000_000_000,
    })),
  );
  const message = totalsMessage('This month', totals, true);
  assert.ok(message.length <= 4096);
  assert.match(message, /all others: ₦80,000,000,000/);
});

test('all commands work together', async () => {
  const send = makeBot(fakeStore().store);
  await send('/start');
  await send('/help');
  assert.match(replies[0] ?? '', /\/add 2500 food lunch/);
  assert.equal(replies[0], replies[1]);

  replies = [];
  await send('/add 2500 Food lunch');
  await send('/add $20 software hosting');
  await send('/today');
  await send('/month');
  await send('/recent');
  await send('/undo');
  await send('/undo');
  await send('/undo');
  await send('hello');
  assert.deepEqual(replies, [
    'Saved: ₦2,500 - food (lunch)',
    'Saved: $20 - software (hosting)',
    'Today\n\nTotal: ₦2,500\n\nTotal: $20',
    'This month\n\nTotal: ₦2,500\n- food: ₦2,500\n\nTotal: $20\n- software: $20',
    'Recent entries\n1 Dec: $20 - software (hosting)\n1 Dec: ₦2,500 - food (lunch)',
    'Deleted: $20 - software (hosting)',
    'Deleted: ₦2,500 - food (lunch)',
    'There is nothing to delete.',
    "I don't understand that. Send /help to see what I can do.",
  ]);
});

test('/stats separates money in from money out', async () => {
  const { store, addBank } = fakeStore();
  const send = makeBot(store);
  await send('/stats');
  await send('/income 50000 Salary November');
  await send('/income 5,000.50 gift');
  await send('/income $10 refund');
  await send('/add 2500 food lunch');
  await send('/add $30 software');
  // An OPay transfer from earlier in the month that still needs a category.
  addBank(OWNER, { createdAt: new Date('2026-12-01T01:00:00Z') });
  // Last month's and other people's entries must not be counted.
  addBank(OWNER);
  addBank(STRANGER, { createdAt: new Date('2026-12-01T01:00:00Z') });

  replies = [];
  await send('/stats');
  const expected = [
    'NAIRA',
    'Money in: ₦55,000.50',
    '- salary: ₦50,000',
    '   • ₦50,000 - November, 1 Dec',
    '- gift: ₦5,000.50',
    '   • ₦5,000.50 - no note, 1 Dec',
    '',
    'Money out: ₦4,500',
    '- food: ₦2,500',
    '   • ₦2,500 - lunch, 1 Dec',
    '- uncategorized: ₦2,000',
    '   • ₦2,000 - EXAMPLE SHOP, 1 Dec',
    '',
    'Difference: +₦50,500.50',
    '',
    'DOLLARS',
    'Money in: $10',
    '- refund: $10',
    '   • $10 - no note, 1 Dec',
    '',
    'Money out: $30',
    '- software: $30',
    '   • $30 - no note, 1 Dec',
    '',
    'Difference: -$20',
  ].join('\n');
  assert.equal(replies[0], `This month\n\n${expected}`);
  await send('/stats today');
  assert.equal(replies[1], `Today\n\n${expected.replaceAll(', 1 Dec', '')}`);

  // Money in must never count as spending.
  await send('/today');
  assert.equal(replies[2], 'Today\n\nTotal: ₦4,500\n\nTotal: $30');
  await send('/month');
  assert.doesNotMatch(replies[3] ?? '', /salary|gift|refund/);
  await send('/stats year');
  assert.match(replies[4] ?? '', /Use \/stats/);
});

test('/opening sets the balance that /stats starts from', async () => {
  const { store, rows } = fakeStore();
  // Last month's and other people's opening balances must not be used.
  await store.setOpening(OWNER, '2026-11-01', { amountMinor: 999, currency: 'NGN' });
  await store.setOpening(STRANGER, '2026-12-01', { amountMinor: 999, currency: 'NGN' });
  const send = makeBot(store);
  await send('/opening');
  await send('/opening 40000');
  await send('/opening 50,000.50');
  await send('/opening $0');
  await send('/opening');
  assert.match(replies[0] ?? '', /^No opening balance for December 2026 yet\./);
  assert.equal(replies[2], 'Opening balance for December 2026 set to ₦50,000.50');
  assert.match(replies[4] ?? '', /^Opening balance for December 2026: ₦50,000\.50 and \$0\n/);

  // It isn't income, spending or an entry that /undo can delete.
  assert.equal(rows.length, 0);
  await send('/income 10000 gift');
  await send('/add 2500 food');
  await send('/add $5 software');
  replies = [];
  await send('/stats');
  assert.equal(
    replies[0],
    [
      'This month',
      '',
      'NAIRA',
      'Opening balance: ₦50,000.50',
      '',
      'Money in: ₦10,000',
      '- gift: ₦10,000',
      '   • ₦10,000 - no note, 1 Dec',
      '',
      'Money out: ₦2,500',
      '- food: ₦2,500',
      '   • ₦2,500 - no note, 1 Dec',
      '',
      'Difference: +₦7,500',
      'Expected balance: ₦57,500.50',
      '',
      'DOLLARS',
      'Opening balance: $0',
      '',
      'Money in: $0',
      '',
      'Money out: $5',
      '- software: $5',
      '   • $5 - no note, 1 Dec',
      '',
      'Difference: -$5',
      'Expected balance: -$5',
    ].join('\n'),
  );
  await send('/stats today');
  assert.doesNotMatch(replies[1] ?? '', /Opening|Expected/);
});

test('/opening rejects invalid amounts and works before any entries', async () => {
  const { store } = fakeStore();
  const send = makeBot(store);
  for (const amount of ['-5', 'abc', '50 000', '1.234', '1000000000.01']) {
    await send(`/opening ${amount}`);
    assert.match(replies.at(-1) ?? '', /^Use: \/opening amount/, amount);
  }
  assert.deepEqual(await store.openings(OWNER, '2026-12-01'), []);
  await send('/opening 1000');
  await send('/stats');
  assert.match(replies.at(-1) ?? '', /Difference: ₦0\nExpected balance: ₦1,000$/);
  assert.equal(parseMoney('0'), null); // Zero is still not allowed for /add.
});

test('opening balances use the month in Nigeria', () => {
  assert.equal(lagosMonthKey(new Date('2026-12-31T22:59:59Z')), '2026-12-01');
  assert.equal(lagosMonthKey(new Date('2026-12-31T23:00:00Z')), '2027-01-01');
});

test('money in can be added, seen and undone', async () => {
  const { store, rows } = fakeStore();
  const send = makeBot(store);
  await send('/stats');
  await send('/income');
  await send('/income 50000 salary November');
  await send('/recent');
  await send('/undo');
  assert.deepEqual(replies, [
    'This month: nothing saved yet.',
    'Use: /income amount source note\nExample: /income 50000 salary November',
    'Saved: +₦50,000 - salary (November)',
    'Recent entries\n1 Dec: +₦50,000 - salary (November)',
    'Deleted: +₦50,000 - salary (November)',
  ]);
  assert.equal(rows.length, 0);
});

test('long stats fit in one Telegram message', () => {
  const totals = (['NGN', 'USD'] as const).flatMap((currency) =>
    Array.from({ length: 100 }, (_, i) => ({
      currency,
      category: String(i).padEnd(30, 'x'),
      amountMinor: 100_000_000_000,
    })),
  );
  const openings = (['NGN', 'USD'] as const).map((currency) => ({
    currency,
    amountMinor: 100_000_000_000,
  }));
  const message = statsMessage({
    title: 'This month',
    income: totals,
    expenses: totals,
    openings,
  });
  assert.ok(message.length <= 4096);
  assert.match(message, /all others: ₦92,000,000,000/);
  assert.match(message, /Difference: ₦0/);
});

test('stats with many entries fit, and the totals stay complete', async () => {
  const { store, addBank } = fakeStore();
  for (let i = 0; i < 150; i++) {
    addBank(OWNER, {
      category: `category${i % 12}`,
      note: `${i} `.padEnd(200, '₦'),
      createdAt: new Date('2026-12-01T01:00:00Z'),
      needsCategory: false,
    });
  }
  await makeBot(store)('/stats');
  const text = replies[0] ?? '';
  assert.ok(text.length <= 3600);
  assert.match(text, /Money out: ₦300,000\n/);
  assert.match(text, /• ₦2,000 - 149 ₦+…, 1 Dec/); // The newest entry.
  assert.match(text, /Some entries may not be listed/);
});

test('stats list several entries under the right category', async () => {
  const send = makeBot(fakeStore().store);
  await send('/add 3000 food rice');
  await send('/add 500 transport bus');
  await send('/add 5000 food chicken and chips');
  // The same word for money in must stay separate.
  await send('/income 700 food refund');
  await send('/stats today');
  assert.match(replies.at(-1) ?? '', /Money in: ₦700\n- food: ₦700\n {3}• ₦700 - refund\n\n/);
  assert.match(
    replies.at(-1) ?? '',
    /- food: ₦8,000\n {3}• ₦5,000 - chicken and chips\n {3}• ₦3,000 - rice\n- transport: ₦500\n {3}• ₦500 - bus\n/,
  );
  assert.doesNotMatch(replies.at(-1) ?? '', /may not be listed/);
});

test('a repeated message is only saved once', async () => {
  const { store, rows } = fakeStore();
  const send = makeBot(store);
  await send('/add 100 food', { messageId: 7 });
  await send('/add 100 food', { messageId: 7 });
  assert.equal(rows.length, 1);
  assert.equal(replies[1], 'That was already saved.');
});

test('messages that arrive together are handled in order', async () => {
  const { store, rows } = fakeStore();
  const send = makeBot(store);
  await Promise.all([send('/add 100 food'), send('/undo'), send('/add 200 fuel')]);
  assert.deepEqual(replies, ['Saved: ₦100 - food', 'Deleted: ₦100 - food', 'Saved: ₦200 - fuel']);
  assert.equal(rows.length, 1);
});

test('ignores strangers and group chats', async () => {
  const { store, rows } = fakeStore();
  const send = makeBot(store);
  await send('/add 100 food', { from: STRANGER });
  await send('/add 100 food', { group: true });
  assert.deepEqual(replies, []);
  assert.equal(rows.length, 0);
});

test('setup mode only shows the Telegram ID', async () => {
  const { store, rows } = fakeStore();
  const send = makeBot(store, []);
  await send('/add 100 food');
  assert.equal(replies.length, 1);
  assert.match(replies[0] ?? '', /Your Telegram ID is 42/);
  assert.equal(rows.length, 0);
});

test('replies safely when the database fails', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const { store } = fakeStore();
  store.recent = () => Promise.reject(new Error('failed with sb_secret_example'));
  await makeBot(store)('/recent');
  assert.deepEqual(replies, ['Something went wrong. Check /recent before you try again.']);
  assert.equal(log.mock.callCount(), 1);
  assert.ok(!JSON.stringify(log.mock.calls[0]?.arguments).includes('sb_secret_example'));
});
