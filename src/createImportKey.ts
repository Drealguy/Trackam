// Creates the key that lets the Gmail script add bank expenses, and nothing else.
// Run it with: npm run import-key
import { randomBytes } from 'node:crypto';
import { config } from 'dotenv';
import { hashImportKey } from './database/access.js';
import { checkError, createDatabase } from './database/client.js';
import { parseEnv } from './utils/env.js';
import { safeErrorMessage } from './utils/errors.js';

async function main(): Promise<void> {
  config({ quiet: true });
  const env = parseEnv(process.env);
  const [userId, ...others] = env.ALLOWED_TELEGRAM_USER_IDS;
  if (userId === undefined || others.length > 0) {
    throw new Error(
      'ALLOWED_TELEGRAM_USER_IDS must contain exactly one ID to create an import key.',
    );
  }

  const key = randomBytes(32).toString('hex');
  const keyHash = hashImportKey(key);
  const { error } = await createDatabase(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY)
    .from('import_keys')
    .upsert({ telegram_user_id: userId, key_hash: keyHash }, { onConflict: 'telegram_user_id' });
  checkError('save the import key', error);

  console.log('Your new import key is below. Any older key has stopped working.');
  console.log('Add it to Google Apps Script as IMPORT_KEY. Keep it private.\n');
  console.log(key);
}

main().catch((error: unknown) => {
  console.error(safeErrorMessage(error));
  process.exitCode = 1;
});
