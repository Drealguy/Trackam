export const CURRENCIES = ['NGN', 'USD'] as const;
export type Currency = (typeof CURRENCIES)[number];

export interface Money {
  amountMinor: number;
  currency: Currency;
}

const SYMBOLS: Record<Currency, string> = { NGN: '₦', USD: '$' };
const MAX_AMOUNT_MINOR = 100_000_000_000; // 1 billion naira or dollars

/** Reads amounts such as 2500, 2,500.50, ₦2500 and $20. Returns null if invalid. */
export function parseMoney(input: string, { allowZero = false } = {}): Money | null {
  const match = /^([₦$])?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(input);
  if (!match) return null;
  const [, symbol, whole = '', decimals = ''] = match;
  // Joins the digits as text, so there is no decimal rounding.
  const amountMinor = Number(whole.replaceAll(',', '') + decimals.padEnd(2, '0'));
  if (amountMinor > MAX_AMOUNT_MINOR || (amountMinor === 0 && !allowZero)) return null;
  return { amountMinor, currency: symbol === '$' ? 'USD' : 'NGN' };
}

export function formatMoney({ amountMinor, currency }: Money): string {
  const whole = Math.floor(amountMinor / 100).toLocaleString('en-US');
  const decimals = amountMinor % 100;
  const suffix = decimals === 0 ? '' : `.${String(decimals).padStart(2, '0')}`;
  return `${SYMBOLS[currency]}${whole}${suffix}`;
}
