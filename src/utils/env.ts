import { z } from 'zod';

const envSchema = z.object({
  TELEGRAM_BOT_TOKEN: z
    .string('is missing')
    .regex(/^\d+:[A-Za-z0-9_-]{30,}$/, 'must be the full token from BotFather'),
  SUPABASE_URL: z.url('must be your Supabase project URL'),
  SUPABASE_SECRET_KEY: z
    .string('is missing')
    .regex(/^sb_secret_\S+$/, 'must be a secret key starting with sb_secret_'),
  ALLOWED_TELEGRAM_USER_IDS: z
    .string()
    .default('')
    .refine(
      (value) => value.trim() === '' || /^\s*\d+(\s*,\s*\d+)*\s*$/.test(value),
      'must be numeric Telegram user IDs separated by commas',
    )
    .transform((value) => new Set(value.split(',').map(Number).filter(Boolean))),
});

export type Env = z.infer<typeof envSchema>;

/** Checks the settings. Error messages never include their values. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  // Blank settings count as missing, so optional ones can be left empty.
  const filled = Object.fromEntries(Object.entries(source).filter(([, value]) => value?.trim()));
  const result = envSchema.safeParse(filled);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => `- ${issue.path.join('.')} ${issue.message}`);
  throw new Error(`Fix these settings in .env:\n${problems.join('\n')}`);
}
