/** Returns an error message that is safe to log, with tokens and keys removed. */
export function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Unknown error';
  return message
    .replace(/\d+:[A-Za-z0-9_-]{30,}/g, '[REDACTED]')
    .replace(/sb_secret_[A-Za-z0-9_-]+/g, '[REDACTED]');
}
