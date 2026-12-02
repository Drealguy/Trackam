import { createHash } from 'node:crypto';
import { z } from 'zod';
import { checkError, type Database } from './client.js';

/** Only this one-way hash is saved, so the key can't be recovered from the database. */
export function hashImportKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

/** Returns the Telegram user ID that an import key belongs to, or null if it's wrong. */
export async function findImportKeyOwner(db: Database, key: string): Promise<number | null> {
  const { data, error } = await db
    .from('import_keys')
    .select('telegram_user_id')
    .eq('key_hash', hashImportKey(key));
  checkError('check the import key', error);
  const rows = z.array(z.object({ telegram_user_id: z.number().int() })).parse(data);
  return rows[0]?.telegram_user_id ?? null;
}

/** Returns false if this Telegram update has already been received. */
export async function claimUpdate(db: Database, updateId: number): Promise<boolean> {
  const { data, error } = await db.rpc('claim_telegram_update', { p_update_id: updateId });
  checkError('check the Telegram update', error);
  return z.boolean().parse(data);
}
