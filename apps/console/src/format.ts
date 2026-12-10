// SPDX-License-Identifier: Apache-2.0
// How figures, dates and names are written on screen. Money is held as whole millionths of the workspace's
// currency ("micros") and is only turned into text here.
import { CURRENCY_SYMBOLS, WHOLE_UNIT_CURRENCIES, type MetricValue } from '@acp/contracts';

const SYMBOL = CURRENCY_SYMBOLS;
export const currencySymbol = (currency: string | undefined): string => (currency ? (SYMBOL[currency] ?? `${currency} `) : '$');

/** An amount in the workspace currency. Unknown amounts read "N/A", never zero. */
export function money(micros: number | null | undefined, currency?: string, precise = false): string {
  if (micros === null || micros === undefined || Number.isNaN(micros)) return 'N/A';
  const v = micros / 1_000_000;
  // Amounts under one unit keep four decimals so small costs do not read as zero; zero itself stays plain.
  // Won and yen are written whole.
  const digits = currency && WHOLE_UNIT_CURRENCIES.includes(currency) ? 0 : precise || (v !== 0 && Math.abs(v) < 1) ? 4 : 2;
  return `${v < 0 ? '-' : ''}${currencySymbol(currency)}${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function metric(v: MetricValue | undefined, currency?: string): string {
  if (!v || v.value === null || v.value === undefined) return 'N/A';
  switch (v.unit) {
    case 'money':
      return money(v.value, currency);
    case 'percent':
      return `${v.value.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
    case 'hours':
      return `${v.value.toLocaleString('en-US', { maximumFractionDigits: 1 })} h`;
    default:
      return v.value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
}

/** Headline form for cards: amounts of 1,000 or more drop the cents. */
export function headline(v: MetricValue | undefined, currency?: string): string {
  if (v && v.unit === 'money' && v.value !== null && Math.abs(v.value) >= 1_000_000_000) return `${v.value < 0 ? '-' : ''}${currencySymbol(currency)}${Math.round(Math.abs(v.value) / 1_000_000).toLocaleString('en-US')}`;
  return metric(v, currency);
}

export function chartValue(v: MetricValue | undefined): number | null {
  if (!v || v.value === null) return null;
  return v.unit === 'money' ? v.value / 1_000_000 : v.value;
}

/** What someone typed into an amount box ("1,050.50") as micros, or null when it is not an amount of 0 or more. */
export function toMicros(text: string): number | null {
  // A currency symbol in front is fine; a minus sign or words are not an amount.
  const t = text.replace(/[,\s]/g, '').replace(/^(S\$|A\$|\$|RM|₹|CN¥|JP¥|¥|₩)/, '');
  if (!/^\d+(\.\d{1,6})?$/.test(t)) return null;
  const micros = Math.round(Number(t) * 1_000_000);
  return Number.isSafeInteger(micros) ? micros : null;
}

/** Micros as the text an amount box starts with ("1050.50"); nothing for zero or unknown. */
export function amountText(micros: number | null | undefined): string {
  if (!micros) return '';
  return (micros / 1_000_000).toFixed(6).replace(/\.?0+$/, '');
}

/** What someone typed into a count box as a whole number of 0 or more, or null. */
export function toCount(text: string): number | null {
  const t = text.replace(/[,\s]/g, '');
  return /^\d{1,10}$/.test(t) ? Number(t) : null;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026-11" reads as "November 2026". */
export function monthLabel(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  const name = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && name ? `${name} ${m[1]}` : month;
}

/** The current UTC month and the `count - 1` before it, newest first. */
export function recentMonths(count: number, now: Date = new Date()): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) out.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  return out;
}

export function dateTime(iso: string | undefined | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function day(iso: string | undefined | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export const short = (s: string | undefined, n = 12) => (!s ? '—' : s.length > n ? `${s.slice(0, n)}…` : s);
/** Display form of an id-like value: "customer-service" reads as "Customer service". */
export const title = (s: string) => {
  const t = s.replace(/[-_]+/g, ' ');
  return t ? t[0]!.toUpperCase() + t.slice(1) : t;
};
/** A sentence from a server message: first letter capitalised, full stop at the end. */
export const sentence = (s: string) => {
  const t = s.trim();
  if (!t) return t;
  return `${t[0]!.toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}`;
};
