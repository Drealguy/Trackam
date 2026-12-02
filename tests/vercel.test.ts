import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Telegram } from 'telegraf';
import { createBot } from '../src/bot/index.js';
import { hashImportKey } from '../src/database/access.js';
import { createHandlers, webhookSecret } from '../src/vercel.js';
import { fakeStore } from './fakeStore.js';

// Made-up values. These tests never contact Vercel, Telegram or Supabase.
const FAKE_TOKEN = `123456:${'x'.repeat(35)}`;
const OWNER = 42;
const STRANGER = 99;
const IMPORT_KEY = 'a'.repeat(64);

let replies: string[] = [];
Telegram.prototype.callApi = async function (_method: string, payload: unknown) {
  replies.push((payload as { text: string }).text);
  return {} as never;
};
beforeEach(() => {
  replies = [];
});

function setUp(allowed = [OWNER]) {
  const { store, rows, addBank } = fakeStore();
  const allowedUserIds = new Set(allowed);
  const bot = createBot(FAKE_TOKEN, allowedUserIds, store);
  bot.botInfo = {
    id: 1,
    is_bot: true,
    first_name: 'Trackam',
    username: 'test_bot',
    can_join_groups: false,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
  };
  const claimed = new Set<number>();
  const services = {
    botToken: FAKE_TOKEN,
    allowedUserIds,
    bot,
    store,
    claimUpdate: async (id: number) => !claimed.has(id) && Boolean(claimed.add(id)),
    findImportKeyOwner: async (key: string) => (key === IMPORT_KEY ? OWNER : null),
    // 3 PM in Lagos, when no daily message is due.
    now: () => new Date('2026-12-02T14:00:00Z'),
  };
  return { services, handlers: createHandlers(services), rows, addBank, claimed };
}

function telegramRequest(body?: unknown, secret = webhookSecret(FAKE_TOKEN)): Request {
  return new Request('https://example.com/api/telegram', {
    headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
    ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
  });
}

function askRequest(authorization = `Bearer ${IMPORT_KEY}`, method = 'POST'): Request {
  return new Request('https://example.com/api/ask', { method, headers: { authorization } });
}

function command(updateId: number, text: string, from = OWNER) {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: Date.UTC(2026, 11, 1, 12) / 1000,
      from: { id: from, is_bot: false, first_name: 'Test' },
      chat: { id: from, type: 'private', first_name: 'Test' },
      text,
      entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0]?.length }],
    },
  };
}

test('makes a secret that Telegram accepts and that hides the token', () => {
  const secret = webhookSecret(FAKE_TOKEN);
  assert.match(secret, /^[A-Za-z0-9_-]{1,256}$/);
  assert.notEqual(secret, webhookSecret(`${FAKE_TOKEN}y`));
  assert.ok(!secret.includes(FAKE_TOKEN));
});

test('only accepts Telegram requests with the right secret', async () => {
  const { handlers, rows, claimed } = setUp();
  for (const secret of ['', 'wrong', 'a'.repeat(64)]) {
    const response = await handlers.telegram(telegramRequest(command(1, '/add 5 food'), secret));
    assert.equal(response.status, 401);
    assert.equal((await handlers.telegram(telegramRequest(undefined, secret))).status, 401);
  }
  assert.equal(rows.length, 0);
  assert.equal(claimed.size, 0);
});

test('handles commands from Telegram', async () => {
  const { handlers, rows } = setUp();
  const response = await handlers.telegram(telegramRequest(command(1, '/add 2500 food lunch')));
  assert.equal(response.status, 200);
  assert.equal(rows.length, 1);
  assert.deepEqual(replies, ['Saved: ₦2,500 - food (lunch)']);
});

test('a repeated /undo only deletes one expense', async () => {
  const { handlers, rows } = setUp();
  await handlers.telegram(telegramRequest(command(1, '/add 100 food')));
  await handlers.telegram(telegramRequest(command(2, '/add 200 fuel')));
  const undo = command(3, '/undo');
  await Promise.all([
    handlers.telegram(telegramRequest(undo)),
    handlers.telegram(telegramRequest(undo)),
  ]);
  assert.equal(rows.length, 1);
});

test('does nothing if it cannot check for repeats', async () => {
  const { services, rows } = setUp();
  services.claimUpdate = () => Promise.reject(new Error('example failure'));
  const request = telegramRequest(command(1, '/add 100 food'));
  await assert.rejects(createHandlers(services).telegram(request));
  assert.equal(rows.length, 0);
});

test('ignores strangers and invalid updates without using the database', async () => {
  const { handlers, claimed } = setUp();
  for (const body of [command(1, '/add 5 food', STRANGER), {}, null, { update_id: 'x' }]) {
    assert.equal((await handlers.telegram(telegramRequest(body))).status, 200);
  }
  assert.equal(claimed.size, 0);
  assert.deepEqual(replies, []);
});

test('the setup check needs an approved user', async () => {
  const ready = await setUp().handlers.telegram(telegramRequest());
  assert.deepEqual(await ready.json(), { app: 'trackam', result: 'ready' });
  assert.equal((await setUp([]).handlers.telegram(telegramRequest())).status, 500);
});

test('the Gmail script can make the bot ask about new expenses', async () => {
  const { handlers, rows, addBank } = setUp();
  addBank(OWNER);
  addBank(STRANGER);
  assert.equal((await handlers.ask(askRequest())).status, 200);
  assert.equal((await handlers.ask(askRequest())).status, 200);
  assert.equal(replies.length, 1);
  assert.match(replies[0] ?? '', /What was this for/);
  assert.deepEqual(
    rows.map((row) => row.asked),
    [true, false],
  );
});

test('regular checks also send daily messages, even if bank questions fail', async () => {
  const { services } = setUp();
  services.now = () => new Date('2026-12-02T22:00:00Z'); // 11 PM in Lagos.
  services.store.needingCategory = () => Promise.reject(new Error('example failure'));
  const handlers = createHandlers(services);
  await assert.rejects(handlers.ask(askRequest()), /example failure/);
  await assert.rejects(handlers.ask(askRequest()), /example failure/);
  assert.deepEqual(replies, ['Your day: 2 Dec: nothing saved yet.']);
});

test('only a valid import key for an approved user can ask', async () => {
  const { handlers, addBank } = setUp();
  addBank(OWNER);
  for (const value of ['', IMPORT_KEY, `Bearer ${'b'.repeat(64)}`, 'Bearer short']) {
    assert.equal((await handlers.ask(askRequest(value))).status, 401, value);
  }
  assert.equal((await handlers.ask(askRequest(undefined, 'GET'))).status, 405);
  assert.equal((await setUp([STRANGER]).handlers.ask(askRequest())).status, 401);
  assert.deepEqual(replies, []);
});

test('import keys are hashed the same way as in the database', () => {
  // A published SHA-256 test value.
  assert.equal(
    hashImportKey('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});
