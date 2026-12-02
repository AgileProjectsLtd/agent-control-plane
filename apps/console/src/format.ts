// SPDX-License-Identifier: Apache-2.0
import type { MetricValue } from '@acp/contracts';

export function usd(micro: number | null | undefined, precise = false): string {
  if (micro === null || micro === undefined || Number.isNaN(micro)) return 'N/A';
  const v = micro / 1_000_000;
  const digits = precise || Math.abs(v) < 1 ? 4 : 2;
  return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function metric(v: MetricValue | undefined): string {
  if (!v || v.value === null || v.value === undefined) return 'N/A';
  switch (v.unit) {
    case 'micro_usd':
      return usd(v.value);
    case 'percent':
      return `${v.value.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
    case 'ms':
      return `${v.value.toLocaleString('en-US')} ms`;
    case 'hours':
      return `${v.value.toLocaleString('en-US', { maximumFractionDigits: 1 })} h`;
    default:
      return v.value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
}

export function chartValue(v: MetricValue | undefined): number | null {
  if (!v || v.value === null) return null;
  return v.unit === 'micro_usd' ? v.value / 1_000_000 : v.value;
}

export function dateTime(iso: string | undefined | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function relative(iso: string | undefined | null): string {
  if (!iso) return '—';
  const ms = Date.now() - Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const m = Math.round(ms / 60000);
  if (Math.abs(m) < 1) return 'just now';
  if (Math.abs(m) < 60) return m > 0 ? `${m} min ago` : `in ${-m} min`;
  const h = Math.round(m / 60);
  if (Math.abs(h) < 48) return h > 0 ? `${h} h ago` : `in ${-h} h`;
  return dateTime(iso);
}

export const short = (s: string | undefined, n = 12) => (!s ? '—' : s.length > n ? `${s.slice(0, n)}…` : s);
export const label = (s: string) => s.replace(/_/g, ' ');
