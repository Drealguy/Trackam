import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { Telegram } from 'telegraf';
import type { Update } from 'telegraf/types';
import { startBankQuestions } from '../src/bot/bankQuestions.js';
import { COMMAND_MENU, setCommandMenu } from '../src/bot/commandMenu.js';
import { createBot } from '../src/bot/index.js';
import type { ExpenseStore } from '../src/database/expenses.js';
import { fakeStore } from './fakeStore.js';

// Made-up values. These tests never contact Gmail, Telegram or Supabase.
const OWNER = 42;
const STRANGER = 99;
const BOT_ID = 1;
const FAKE_TOKEN = `123456:${'x'.repeat(35)}`;

// ---------- Gmail script ----------

const RECEIVED_AT = Date.parse('2026-11-30T22:18:00Z'); // 11:18 PM in Lagos.
const SIGNED =
  'mx.google.com; dkim=pass header.i=@opay-nigeria.com header.s=abc header.b="a/b+c"; ' +
  'spf=pass (google.com: domain of x@delivery.opay-nigeria.com designates 192.0.2.1 as ' +
  'permitted sender) smtp.mailfrom=x@delivery.opay-nigeria.com; dmarc=pass header.from=opay-nigeria.com';

const EMAIL = `<html><head><style>.a{color:red}</style></head><body>
<p>Dear EXAMPLE PERSON,</p>
<p>Your transfer of <b>&#8358;2,000.00</b> is successful. Your available balance is <b>&#8358;9,876.54</b>.</p>
<p>Transfer Details:</p><table>
<tr><td>Name:</td><td><b>TOM &amp; CO SHOP</b></td></tr>
<tr><td>Bank：</td><td>EXAMPLE BANK</td></tr>
<tr><td>Account&nbsp;Number:</td><td>0000000000</td></tr>
<tr><td>Amount:</td><td>₦2,000.00</td></tr>
<tr><td>Transaction No.:</td><td>111122223333444455556666</td></tr>
<tr><td>Transaction Date:</td><td>Nov 30th, 2026 23:17:09</td></tr>
</table></body></html>`;

function email(id: string, changes: { body?: string; from?: string; auth?: string[] } = {}) {
  const { body = EMAIL, from = 'OPay <no-reply@opay-nigeria.com>', auth = [SIGNED] } = changes;
  return {
    id,
    internalDate: String(RECEIVED_AT),
    payload: {
      mimeType: 'multipart/alternative',
      headers: [
        { name: 'From', value: from },
        ...auth.map((value) => ({ name: 'Authentication-Results', value })),
      ],
      parts: [{ mimeType: 'text/html', body: { data: [...Buffer.from(body)] } }],
    },
  };
}

type Email = ReturnType<typeof email>;

/** Runs the real script with stand-ins for Google's services. */
function loadScript(emails: Email[] = [], status = 200, responseText = '"saved"') {
  const properties = new Map([
    ['SUPABASE_URL', 'https://example.supabase.co/'],
    ['SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_example'],
    ['IMPORT_KEY', 'example-import-key'],
    ['START_AT', String(RECEIVED_AT - 1000)],
  ]);
  const requests: { url: string; payload: string; headers: object }[] = [];
  const logs: string[] = [];
  const response = { status, text: responseText };
  const log = (text: string) => logs.push(text);
  const context = createContext({
    console: { log, warn: log },
    Gmail: {
      Users: {
        Messages: {
          list: () => ({ messages: emails.map(({ id }) => ({ id })) }),
          get: (_user: string, id: string) => emails.find((item) => item.id === id),
        },
      },
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (name: string) => properties.get(name) ?? null,
        setProperty: (name: string, value: string) => properties.set(name, value),
      }),
    },
    UrlFetchApp: {
      fetch: (url: string, options: { payload: string; headers: object }) => {
        requests.push({ url, ...options });
        return { getResponseCode: () => response.status, getContentText: () => response.text };
      },
    },
    Utilities: {
      newBlob: (bytes: number[]) => ({
        getDataAsString: () => Buffer.from(bytes).toString('utf8'),
      }),
    },
  });
  runInContext(
    readFileSync(new URL('../google-apps-script/Code.js', import.meta.url), 'utf8'),
    context,
  );
  const script = context as unknown as {
    isFromOpay(message: Email): boolean;
    parseTransfer(body: string, receivedAt: number): { ok: boolean; transfer?: object };
    importTransfers(): void;
    checkConnection(): void;
    preview(): void;
  };
  return { script, properties, requests, logs, response };
}

test('reads an OPay transfer, using Nigerian time', () => {
  const result = loadScript().script.parseTransfer(EMAIL, RECEIVED_AT);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    ok: true,
    gapMinutes: 1,
    transfer: {
      transactionId: '111122223333444455556666',
      amountMinor: 200_000,
      recipient: 'TOM & CO SHOP',
      occurredAt: '2026-11-30T22:17:09.000Z',
    },
  });
});

test('does not guess when an email looks wrong', () => {
  const { script } = loadScript();
  const changed = {
    'money received': EMAIL.replace('Your transfer of', 'You received'),
    'different amounts': EMAIL.replace('<td>₦2,000.00', '<td>₦3,000.00'),
    'missing transaction number': EMAIL.replace('111122223333444455556666', ''),
    'impossible date': EMAIL.replace('Nov 30th', 'Nov 31st'),
    'unknown month': EMAIL.replace('Nov 30th', 'Abc 30th'),
    'zero amount': EMAIL.replaceAll('2,000.00', '0.00'),
    'time after the email': EMAIL.replace('23:17:09', '23:59:59'),
    'very old transaction': EMAIL.replace('Nov 30th', 'Nov 20th'),
    empty: '',
  };
  for (const [name, body] of Object.entries(changed)) {
    assert.equal(script.parseTransfer(body, RECEIVED_AT).ok, false, name);
  }
});

test("only trusts emails with OPay's signature", () => {
  const { script } = loadScript();
  assert.equal(script.isFromOpay(email('1')), true);
  const fake = 'mx.google.com; dkim=pass header.i=@evil.com';
  const untrusted = {
    'other sender': email('1', { from: 'OPay <no-reply@evil.com>' }),
    'address in the name': email('1', { from: '"no-reply@opay-nigeria.com" <a@evil.com>' }),
    'similar domain': email('1', { from: 'OPay <no-reply@opay-nigeria.com.evil.com>' }),
    'no result': email('1', { auth: [] }),
    'failed signature': email('1', { auth: [SIGNED.replace('dkim=pass', 'dkim=fail')] }),
    'other signature': email('1', { auth: [fake] }),
    'similar signature': email('1', { auth: [`${fake.replace('evil', 'opay-nigeria.com.evil')}`] }),
    'fake result added by the sender': email('1', { auth: [fake, SIGNED] }),
    'not checked by Gmail': email('1', { auth: [SIGNED.replace('mx.google.com', 'evil.com')] }),
    'fake result in quotes': email('1', {
      auth: [`${fake}; spf=pass smtp.mailfrom="; dkim=pass header.i=@opay-nigeria.com "@evil.com`],
    }),
    'fake result in a comment': email('1', {
      auth: [`${fake}; spf=pass (a (b) ; dkim=pass header.i=@opay-nigeria.com ; c)`],
    }),
  };
  for (const [name, message] of Object.entries(untrusted)) {
    assert.equal(script.isFromOpay(message), false, name);
  }
});

test('sends each transfer once, without private details', () => {
  const { script, requests, logs, properties } = loadScript([email('1')]);
  script.importTransfers();
  script.importTransfers();
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.url, 'https://example.supabase.co/rest/v1/rpc/import_bank_expense');
  assert.deepEqual(JSON.parse(requests[0]?.payload ?? ''), {
    p_key: 'example-import-key',
    p_transaction_id: '111122223333444455556666',
    p_amount_minor: 200_000,
    p_recipient: 'TOM & CO SHOP',
    p_occurred_at: '2026-11-30T22:17:09.000Z',
  });
  assert.ok(properties.has('CHECKED_UNTIL'));
  assert.deepEqual(logs, []);
});

test('one bad email does not block the others, and is tried again', () => {
  const emails = [email('new'), email('bad', { body: 'unreadable' })];
  const { script, requests, properties } = loadScript(emails);
  assert.throws(() => script.importTransfers(), /1 OPay email/);
  assert.throws(() => script.importTransfers(), /1 OPay email/);
  assert.equal(requests.length, 1);
  assert.equal(properties.has('CHECKED_UNTIL'), false);
});

test('tries again after a database error', () => {
  const { script, requests, response } = loadScript([email('1')], 500);
  assert.throws(() => script.importTransfers(), /HTTP 500/);
  response.status = 200;
  script.importTransfers();
  assert.equal(requests.length, 2);
});

test('skips fake emails and emails from before setup', () => {
  const fake = loadScript([email('1', { auth: [] })]);
  fake.script.importTransfers();
  assert.equal(fake.requests.length, 0);

  const old = loadScript([email('1')]);
  old.properties.set('START_AT', String(RECEIVED_AT + 1000));
  old.script.importTransfers();
  assert.equal(old.requests.length, 0);
});

test('preview saves nothing and hides private details', () => {
  const { script, requests, logs } = loadScript([email('1'), email('2', { auth: [] })]);
  script.preview();
  assert.equal(requests.length, 0);
  assert.equal(logs[0], 'Email 1: OK (email arrived 1 min after the transaction)');
  assert.match(logs[1] ?? '', /NOT TRUSTED/);
  assert.doesNotMatch(logs.join(), /2,000|TOM|9,876|1111/);
});

test('tells the bot on Vercel to ask, even if an email cannot be imported', () => {
  const { script, requests, properties } = loadScript([email('bad', { body: 'unreadable' })]);
  properties.set('BOT_URL', 'https://example.vercel.app/');
  assert.throws(() => script.importTransfers(), /1 OPay email/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.url, 'https://example.vercel.app/api/ask');
  assert.deepEqual({ ...requests[0]?.headers }, { Authorization: 'Bearer example-import-key' });
  assert.equal(requests[0]?.payload, undefined);
});

test('reports a problem with the bot on Vercel after saving transfers', () => {
  const { script, requests, properties, response } = loadScript();
  properties.set('BOT_URL', 'https://example.vercel.app');
  response.status = 500;
  assert.throws(() => script.importTransfers(), /did not respond properly \(HTTP 500\)/);
  assert.ok(properties.has('CHECKED_UNTIL'));
  properties.set('BOT_URL', 'http://example.com');
  assert.throws(() => script.importTransfers(), /BOT_URL should look like/);
  assert.equal(requests.length, 1);
});

test('checks the keys and refuses a secret key', () => {
  const works = loadScript([], 400, '{"message":"Invalid transaction"}');
  works.script.checkConnection();
  assert.equal(JSON.parse(works.requests[0]?.payload ?? '').p_amount_minor, 0);
  const wrong = loadScript([], 403, '{"message":"Invalid import key"}');
  assert.throws(() => wrong.script.checkConnection(), /IMPORT_KEY is wrong/);
  const secret = loadScript();
  secret.properties.set('SUPABASE_PUBLISHABLE_KEY', 'sb_secret_example');
  assert.throws(() => secret.script.checkConnection(), /Never use a secret key/);
  assert.equal(secret.requests.length, 0);
});

// ---------- Telegram questions ----------

interface Button {
  text: string;
  callback_data: string;
}
interface Call {
  method: string;
  chat_id?: number;
  text?: string;
  reply_markup?: { inline_keyboard?: Button[][]; force_reply?: boolean };
}

let calls: Call[] = [];
let failingMethod = '';
Telegram.prototype.callApi = async function (method: string, payload: unknown) {
  if (method === failingMethod) throw new Error('example Telegram failure');
  calls.push({ ...(payload as object), method });
  return {} as never;
};
beforeEach(() => {
  calls = [];
  failingMethod = '';
});

const buttons = (call?: Call) => call?.reply_markup?.inline_keyboard?.flat() ?? [];
const visible = () => calls.filter((call) => call.method !== 'answerCallbackQuery');

function makeBot(store: ExpenseStore) {
  const bot = createBot(FAKE_TOKEN, new Set([OWNER]), store);
  bot.botInfo = {
    id: BOT_ID,
    is_bot: true,
    first_name: 'Trackam',
    username: 'test_bot',
    can_join_groups: false,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
  };
  let nextId = 100;
  const base = (from: number) => ({
    message_id: nextId++,
    date: Date.UTC(2026, 11, 1, 12) / 1000,
    chat: { id: from, type: 'private', first_name: 'Test' },
  });
  const user = (id: number) => ({ id, is_bot: false, first_name: 'Test' });
  return {
    tap: (data: string, from = OWNER) =>
      bot.handleUpdate({
        update_id: nextId++,
        callback_query: {
          id: '1',
          chat_instance: '1',
          from: user(from),
          data,
          message: { ...base(from), from: { ...user(BOT_ID), is_bot: true }, text: 'question' },
        },
      } as Update),
    say: (text: string, promptText?: string, promptFrom = BOT_ID) =>
      bot.handleUpdate({
        update_id: nextId++,
        message: {
          ...base(OWNER),
          from: user(OWNER),
          text,
          ...(text.startsWith('/') && {
            entities: [{ type: 'bot_command', offset: 0, length: text.length }],
          }),
          ...(promptText && {
            reply_to_message: { ...base(OWNER), from: user(promptFrom), text: promptText },
          }),
        },
      } as Update),
  };
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !condition(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(condition());
}

test('asks about each new bank expense once', async (t) => {
  const { store, rows, addBank } = fakeStore();
  const id = addBank(OWNER);
  addBank(STRANGER);
  t.after(startBankQuestions(new Telegram(FAKE_TOKEN), store, new Set([OWNER]), 5));
  await waitFor(() => rows[0]?.asked === true);
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.chat_id, OWNER);
  assert.match(
    calls[0]?.text ?? '',
    /^₦2,000 to EXAMPLE SHOP\n30 Nov, 11:17\spm\. What was this for\?$/i,
  );
  assert.deepEqual(
    buttons(calls[0]).map((button) => button.text),
    ['food', 'transport', 'data', 'bills', '+ New category', 'Not an expense'],
  );
  assert.equal(buttons(calls[0])[0]?.callback_data, `category:${id}:food`);
});

test('does not repeat a question if it cannot be marked as asked', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const { store, addBank } = fakeStore();
  addBank(OWNER);
  let attempts = 0;
  store.markAsked = () => {
    attempts++;
    return Promise.reject(new Error('example failure'));
  };
  t.after(startBankQuestions(new Telegram(FAKE_TOKEN), store, new Set([OWNER]), 5));
  await waitFor(() => attempts >= 3);
  assert.equal(calls.length, 1);
  assert.equal(log.mock.callCount(), 1);
});

test('asks again later if Telegram fails', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { store, rows, addBank } = fakeStore();
  addBank(OWNER);
  failingMethod = 'sendMessage';
  t.after(startBankQuestions(new Telegram(FAKE_TOKEN), store, new Set([OWNER]), 5));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(rows[0]?.asked, false);
  failingMethod = '';
  await waitFor(() => rows[0]?.asked === true);
  assert.equal(calls.length, 1);
});

test('saves and changes a category', async () => {
  const { store, rows, addBank } = fakeStore();
  const id = addBank(OWNER);
  const { tap } = makeBot(store);
  await tap(`category:${id}:food`);
  assert.equal(rows[0]?.category, 'food');
  assert.equal(rows[0]?.needsCategory, false);
  assert.equal(visible()[0]?.method, 'editMessageText');
  assert.equal(visible()[0]?.text, 'Saved: ₦2,000 - food (EXAMPLE SHOP)');

  await tap(buttons(visible()[0])[0]?.callback_data ?? '');
  assert.match(visible()[1]?.text ?? '', /What was this for/);
  await tap(`category:${id}:bills`);
  assert.equal(rows[0]?.category, 'bills');
});

test('still saves when an old tap can no longer be answered', async () => {
  const { store, rows, addBank } = fakeStore();
  const id = addBank(OWNER);
  failingMethod = 'answerCallbackQuery';
  await makeBot(store).tap(`category:${id}:food`);
  assert.equal(rows[0]?.category, 'food');
  assert.match(visible()[0]?.text ?? '', /^Saved/);
});

test('adds a new category, then shows it as a button', async () => {
  const { store, rows, addBank } = fakeStore();
  const id = addBank(OWNER);
  const { tap, say } = makeBot(store);
  await tap(`new:${id}`);
  const prompt = visible()[0];
  assert.equal(prompt?.reply_markup?.force_reply, true);
  assert.equal(visible()[1]?.method, 'deleteMessage');

  await say('two words', prompt?.text);
  assert.match(visible()[2]?.text ?? '', /Use one word/);
  assert.equal(rows[0]?.needsCategory, true);

  await say('Gifts', visible()[2]?.text);
  assert.equal(rows[0]?.category, 'gifts');
  assert.equal(visible()[3]?.text, 'Saved: ₦2,000 - gifts (EXAMPLE SHOP)');

  addBank(OWNER);
  await say('/pending');
  assert.equal(buttons(visible()[4])[0]?.text, 'gifts');
});

test('only accepts replies to its own question', async () => {
  const { store, rows, addBank } = fakeStore();
  const id = addBank(OWNER);
  const { say } = makeBot(store);
  await say('food', `New category for expense #${id}\n`, OWNER);
  await say('food');
  assert.equal(rows[0]?.needsCategory, true);
  assert.match(visible()[0]?.text ?? '', /don't understand/);
});

test('"Not an expense" removes it from totals', async () => {
  const { store, rows, addBank } = fakeStore();
  const id = addBank(OWNER);
  const { tap } = makeBot(store);
  await tap(`remove:${id}`);
  assert.equal(rows.length, 0);
  assert.equal(visible()[0]?.text, 'Not counted as an expense: ₦2,000 to EXAMPLE SHOP');
  await tap(`category:${id}:food`);
  assert.match(visible()[1]?.text ?? '', /already been deleted/);
});

test("buttons can't change other people's or manual expenses", async () => {
  const { store, rows, addBank } = fakeStore();
  const ownId = addBank(OWNER);
  const otherId = addBank(STRANGER);
  const manualId = addBank(OWNER, { bank: false, needsCategory: false, category: 'manual' });
  const { tap } = makeBot(store);
  await tap(`remove:${ownId}`, STRANGER);
  assert.equal(calls.length, 0);
  for (const id of [otherId, manualId]) {
    await tap(`category:${id}:food`);
    await tap(`remove:${id}`);
  }
  assert.deepEqual(
    rows.map((row) => row.category),
    ['uncategorized', 'uncategorized', 'manual'],
  );
});

test('/pending brings back unanswered questions', async () => {
  const { store, addBank } = fakeStore();
  const { say } = makeBot(store);
  await say('/pending');
  assert.match(calls[0]?.text ?? '', /All your bank expenses have a category/);
  addBank(OWNER, { asked: true });
  await say('/pending');
  assert.match(calls[1]?.text ?? '', /What was this for/);
});

test('only approved users get the command menu', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const telegram = new Telegram(FAKE_TOKEN);
  await setCommandMenu(telegram, new Set([OWNER]));
  assert.deepEqual(calls, [
    {
      method: 'setMyCommands',
      commands: COMMAND_MENU,
      scope: { type: 'chat', chat_id: OWNER },
    },
  ]);

  // A Telegram problem must not stop the bot.
  failingMethod = 'setMyCommands';
  await setCommandMenu(telegram, new Set([OWNER]));
  assert.equal(log.mock.callCount(), 1);
});

test('every command in the menu works and is in /help', async () => {
  const { say } = makeBot(fakeStore().store);
  await say('/help');
  const help = calls[0]?.text ?? '';
  for (const { command, description } of COMMAND_MENU) {
    // Telegram's limits.
    assert.match(command, /^[a-z0-9_]{1,32}$/);
    assert.ok(description.length >= 1 && description.length <= 256);
    assert.ok(help.includes(`/${command}`), command);
    calls = [];
    await say(`/${command}`);
    assert.equal(calls.length, 1, command);
    assert.doesNotMatch(calls[0]?.text ?? '', /don't understand|went wrong/, command);
  }
});

test('money in sources are not offered as expense categories', async () => {
  const { store, addBank } = fakeStore();
  const { say } = makeBot(store);
  addBank(OWNER, { kind: 'income', bank: false, needsCategory: false, category: 'salary' });
  addBank(OWNER);
  await say('/pending');
  assert.ok(!buttons(calls[0]).some((button) => button.text === 'salary'));
});

test('every category button fits within Telegram limits', async () => {
  const { store, addBank } = fakeStore();
  addBank(OWNER, { needsCategory: false, category: '₦'.repeat(30) });
  for (let i = 0; i < 20; i++) addBank(OWNER, { needsCategory: false, category: `category${i}` });
  addBank(OWNER);
  await makeBot(store).say('/pending');
  const all = buttons(calls[0]);
  assert.equal(all.length, 14); // 12 categories and 2 other choices.
  for (const button of all) assert.ok(Buffer.byteLength(button.callback_data) <= 64);
});
