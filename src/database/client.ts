import { createClient } from '@supabase/supabase-js';

const REQUEST_TIMEOUT_MS = 20_000;

/** The secret key bypasses row-level security, so every query must filter by user. */
export function createDatabase(url: string, secretKey: string) {
  return createClient(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => {
        const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
        const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
        return fetch(input, { ...init, signal });
      },
    },
  });
}

export type Database = ReturnType<typeof createDatabase>;

export function checkError(action: string, error: { code?: string; message: string } | null): void {
  if (error) throw new Error(`Could not ${action}: ${error.code ?? ''} ${error.message}`);
}
