/* eslint-disable @typescript-eslint/no-unused-vars -- Google runs these functions by name. */

// Sends OPay transfers from Gmail to Trackam. Runs in your own Google account.
//
// Gmail access is read-only. Only the amount, recipient name, date and
// transaction number are sent. Your balance, account numbers and the rest of
// the email are not. Nothing private is written to the log.
//
// If the bot is on Vercel, add its address as BOT_URL in Script properties. The
// script then tells the bot to ask about new expenses. Leave it out otherwise.
//
// Run these from the Apps Script editor:
//   preview - checks your latest OPay emails without saving anything
//   setup   - turns on automatic imports
//   stop    - turns them off

const SENDER = 'no-reply@opay-nigeria.com';
const SIGNING_DOMAIN = 'opay-nigeria.com';
const SUBJECT = 'Transfer Successful';

const CHECK_EVERY_MINUTES = 5;
const PREVIEW_LIMIT = 10;
const MAX_DONE_IDS = 300;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const LAGOS_OFFSET_MS = 60 * MINUTE_MS; // Nigeria is always UTC+1.
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

/** Checks your latest OPay emails. It saves nothing and logs no private details. */
function preview() {
  const ids = findEmails('', PREVIEW_LIMIT);
  if (ids.length === 0) console.log('No OPay transfer emails found in this Gmail account.');
  ids.forEach((id, index) => {
    const message = getMessage(id);
    const result = readTransfer(message);
    let status = result.ok ? 'OK' : `NOT READ: ${result.reason}`;
    if (!isFromOpay(message)) status = "NOT TRUSTED: OPay's signature could not be confirmed";
    const gap =
      result.gapMinutes === undefined
        ? ''
        : ` (email arrived ${result.gapMinutes} min after the transaction)`;
    console.log(`Email ${index + 1}: ${status}${gap}`);
  });
}

/** Checks the settings, then imports new transfers every few minutes. */
function setup() {
  checkConnection();
  if (askForCategories()) console.log('The bot on Vercel works.');
  const properties = PropertiesService.getScriptProperties();
  // Only emails that arrive from now on are imported.
  if (!properties.getProperty('START_AT')) properties.setProperty('START_AT', String(Date.now()));
  stop();
  ScriptApp.newTrigger('importTransfers').timeBased().everyMinutes(CHECK_EVERY_MINUTES).create();
  console.log(`Automatic imports are on. Checking every ${CHECK_EVERY_MINUTES} minutes.`);
}

/** Turns off automatic imports. If you turn them on again, missed emails are imported. */
function stop() {
  ScriptApp.getProjectTriggers()
    .filter((trigger) => trigger.getHandlerFunction() === 'importTransfers')
    .forEach((trigger) => ScriptApp.deleteTrigger(trigger));
  console.log('Automatic imports are off.');
}

/** Google runs this automatically after setup. */
function importTransfers() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // The last check is still running.
  const problems = [];
  try {
    // A problem with one step doesn't stop the other.
    [importNewTransfers, askForCategories].forEach((step) => {
      try {
        step();
      } catch (error) {
        problems.push(error.message);
      }
    });
  } finally {
    lock.releaseLock();
  }
  // An error here makes Google tell you about the problem.
  if (problems.length > 0) throw new Error(problems.join('; '));
}

/** Tells the bot on Vercel to ask about new expenses. Returns false if BOT_URL isn't set. */
function askForCategories() {
  const property = PropertiesService.getScriptProperties().getProperty('BOT_URL');
  const url = (property || '').trim().replace(/\/+$/, '');
  if (!url) return false;
  if (!/^https:\/\/[a-z0-9.-]+$/.test(url)) {
    throw new Error('BOT_URL should look like https://your-project.vercel.app');
  }
  const status = UrlFetchApp.fetch(`${url}/api/ask`, {
    method: 'post',
    headers: { Authorization: `Bearer ${getSetting('IMPORT_KEY')}` },
    followRedirects: false,
    muteHttpExceptions: true, // Keeps the import key out of error messages.
  }).getResponseCode();
  if (status !== 200)
    throw new Error(`the bot on Vercel did not respond properly (HTTP ${status})`);
  return true;
}

function importNewTransfers() {
  const properties = PropertiesService.getScriptProperties();
  const startAt = Number(properties.getProperty('START_AT'));
  if (!startAt) throw new Error('Run setup first.');

  const startedAt = Date.now();
  const checkedUntil = Number(properties.getProperty('CHECKED_UNTIL')) || 0;
  // Goes back an extra day in case an email was slow to appear. The database skips duplicates.
  const searchFrom = Math.max(startAt, checkedUntil - DAY_MS);
  const done = new Set(JSON.parse(properties.getProperty('DONE_IDS') || '[]'));
  const problems = [];

  try {
    const ids = findEmails(` after:${Math.floor(searchFrom / 1000) - 1}`).reverse();
    for (const id of ids) {
      if (done.has(id)) continue;
      try {
        const message = getMessage(id);
        if (Number(message.internalDate) < startAt) continue;
        if (isFromOpay(message)) {
          const result = readTransfer(message);
          if (!result.ok) throw new Error(result.reason);
          sendTransfer(result.transfer);
        } else {
          console.warn("Skipped an email because OPay's signature could not be confirmed.");
        }
        done.add(id);
      } catch (error) {
        problems.push(error.message); // Keep going. This email is tried again next time.
      }
    }
  } finally {
    properties.setProperty('DONE_IDS', JSON.stringify([...done].slice(-MAX_DONE_IDS)));
  }

  if (problems.length > 0) {
    const reasons = [...new Set(problems)].join('; ');
    throw new Error(`${problems.length} OPay email(s) could not be imported: ${reasons}`);
  }
  properties.setProperty('CHECKED_UNTIL', String(startedAt));
}

/** Returns matching email IDs, newest first. */
function findEmails(extraQuery, limit = Infinity) {
  const q = `from:${SENDER} subject:"${SUBJECT}"${extraQuery}`;
  const ids = [];
  let pageToken;
  do {
    const options = { q, maxResults: Math.min(limit, 100) };
    if (pageToken) options.pageToken = pageToken;
    const page = Gmail.Users.Messages.list('me', options);
    (page.messages || []).forEach((message) => ids.push(message.id));
    pageToken = page.nextPageToken;
  } while (pageToken && ids.length < limit);
  return ids.slice(0, limit);
}

function getMessage(id) {
  return Gmail.Users.Messages.get('me', id, { format: 'full' });
}

function getHeaders(message, name) {
  return (message.payload.headers || [])
    .filter((header) => header.name.toLowerCase() === name.toLowerCase())
    .map((header) => header.value);
}

/** Checks the sender's address and Gmail's own check of OPay's DKIM signature. */
function isFromOpay(message) {
  const from = getHeaders(message, 'From');
  if (from.length !== 1) return false;
  const address = (/<([^<>]*)>\s*$/.exec(from[0]) || [null, from[0]])[1];
  if (address.trim().toLowerCase() !== SENDER) return false;

  // Gmail adds its result first. Any later ones could have come from the sender.
  let results = getHeaders(message, 'Authentication-Results')[0] || '';
  // Remove quoted text and comments, which could contain a fake result.
  results = results.replace(/"(?:[^"\\]|\\.)*"/g, '');
  let previous;
  do {
    previous = results;
    results = results.replace(/\([^()]*\)/g, '');
  } while (results !== previous);
  if (/["()]/.test(results)) return false;

  const [checkedBy, ...checks] = results.split(';').map((part) => part.trim());
  return (
    checkedBy === 'mx.google.com' &&
    checks.some((check) => {
      const [result, ...details] = check.toLowerCase().split(/\s+/);
      return (
        result === 'dkim=pass' &&
        details.some((detail) =>
          [`header.i=@${SIGNING_DOMAIN}`, `header.d=${SIGNING_DOMAIN}`].includes(detail),
        )
      );
    })
  );
}

/** Returns the HTML and plain text versions of an email. */
function getBodies(part) {
  const bodies = [];
  if (['text/html', 'text/plain'].includes(part.mimeType) && part.body && part.body.data) {
    const { data } = part.body;
    // Apps Script usually decodes this already, but Gmail's own format is text.
    const bytes = typeof data === 'string' ? Utilities.base64DecodeWebSafe(data) : data;
    bodies.push(Utilities.newBlob(bytes).getDataAsString('UTF-8'));
  }
  (part.parts || []).forEach((child) => bodies.push(...getBodies(child)));
  return bodies;
}

function readTransfer(message) {
  const results = getBodies(message.payload).map((body) =>
    parseTransfer(body, Number(message.internalDate)),
  );
  return (
    results.find((result) => result.ok) ||
    results.find((result) => result.gapMinutes !== undefined) ||
    results[0] || { ok: false, reason: 'the email has no text' }
  );
}

function toPlainText(html) {
  const entities = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/&(?:#(\d{1,6})|#x([\da-f]{1,5})|([a-z]+));/gi, (match, decimal, hex, name) => {
      if (name) return entities[name.toLowerCase()] || match;
      return String.fromCodePoint(decimal ? Number(decimal) : parseInt(hex, 16));
    })
    .replace(/：/g, ':')
    .replace(/[\s​-‍﻿]+/g, ' ');
}

/** Reads a transfer, or explains why it can't. It never guesses. */
function parseTransfer(body, receivedAt) {
  const text = toPlainText(body);
  const money = '(?:₦|NGN) ?([\\d,]+\\.\\d{2})';

  // Only money going out has this sentence.
  const summary = new RegExp(`Your transfer of ${money} is successful`, 'i').exec(text);
  if (!summary) return { ok: false, reason: 'it does not say a transfer was successful' };

  const details = new RegExp(
    'Transfer Details ?: ?Name ?: ?(.{1,200}?) ?Bank ?: ?.{1,200}? ?Account Number ?: ?\\S+ ' +
      `?Amount ?: ?${money} ?Transaction No\\.? ?: ?(\\d{10,40}) ?Transaction Date ?: ?` +
      '([A-Z][a-z]{2}) (\\d{1,2})(?:st|nd|rd|th), ?(\\d{4}) (\\d{2}):(\\d{2}):(\\d{2})(?!\\d)',
  ).exec(text);
  if (!details) return { ok: false, reason: 'the transfer details have a different layout' };

  const [, recipient, amount, transactionId, month, ...numbers] = details;
  if (amount !== summary[1]) return { ok: false, reason: 'the two amounts do not match' };
  const amountMinor = Number(amount.replace(/[,.]/g, ''));
  if (amountMinor < 1) return { ok: false, reason: 'the amount is not valid' };

  const [day, year, hour, minute, second] = numbers.map(Number);
  const local = new Date(Date.UTC(year, MONTHS.indexOf(month), day, hour, minute, second));
  const validDate =
    MONTHS.includes(month) &&
    local.getUTCDate() === day &&
    local.getUTCHours() === hour &&
    local.getUTCMinutes() === minute &&
    local.getUTCSeconds() === second;
  if (!validDate) return { ok: false, reason: 'the date is not valid' };

  // Stops a wrong time zone or date from putting an expense on the wrong day.
  const occurredAt = local.getTime() - LAGOS_OFFSET_MS;
  const gap = receivedAt - occurredAt;
  const gapMinutes = Math.round(gap / MINUTE_MS);
  if (gap < -10 * MINUTE_MS || gap > 3 * DAY_MS) {
    return { ok: false, reason: 'the email and transaction times do not match', gapMinutes };
  }

  return {
    ok: true,
    gapMinutes,
    transfer: {
      transactionId,
      amountMinor,
      recipient: recipient.trim(),
      occurredAt: new Date(occurredAt).toISOString(),
    },
  };
}

function getSetting(name) {
  const value = (PropertiesService.getScriptProperties().getProperty(name) || '').trim();
  if (!value) throw new Error(`Add ${name} under Project Settings > Script properties.`);
  return value;
}

function callDatabase(transfer) {
  const url = getSetting('SUPABASE_URL').replace(/\/+$/, '');
  const key = getSetting('SUPABASE_PUBLISHABLE_KEY');
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url)) {
    throw new Error('SUPABASE_URL should look like https://your-project.supabase.co');
  }
  if (!key.startsWith('sb_publishable_')) {
    throw new Error(
      'SUPABASE_PUBLISHABLE_KEY must start with sb_publishable_. Never use a secret key.',
    );
  }
  return UrlFetchApp.fetch(`${url}/rest/v1/rpc/import_bank_expense`, {
    method: 'post',
    contentType: 'application/json',
    headers: { apikey: key },
    payload: JSON.stringify({
      p_key: getSetting('IMPORT_KEY'),
      p_transaction_id: transfer.transactionId,
      p_amount_minor: transfer.amountMinor,
      p_recipient: transfer.recipient,
      p_occurred_at: transfer.occurredAt,
    }),
    followRedirects: false,
    muteHttpExceptions: true, // Keeps the import key out of error messages.
  });
}

function sendTransfer(transfer) {
  const status = callDatabase(transfer).getResponseCode();
  if (status !== 200) throw new Error(`the database did not accept it (HTTP ${status})`);
}

/** Sends a transaction that is always refused, to check the keys without saving anything. */
function checkConnection() {
  const response = callDatabase({
    transactionId: '0',
    amountMinor: 0,
    recipient: '',
    occurredAt: new Date(0).toISOString(),
  });
  const text = response.getContentText();
  if (text.includes('Invalid transaction')) {
    console.log('The database connection works.');
    return;
  }
  if (text.includes('Invalid import key')) {
    throw new Error('IMPORT_KEY is wrong. Run npm run import-key again and use the new key.');
  }
  throw new Error(
    `Could not connect to the database (HTTP ${response.getResponseCode()}). ` +
      'Check that you ran 002_bank_emails.sql and that the URL and publishable key are correct.',
  );
}
