import { LIMITS_PROVIDERS, type LimitsProvider, type PlanWindow } from '../../shared/protocol/usage.js';
import { MAC_LIMITS_MAX_ACCOUNTS, MAC_LIMITS_MAX_WINDOWS, type MacLimitsFrame } from '../../shared/protocol/mac-limits.js';

export const MAC_LIMITS_BYTES = 16 * 1024;
const accountPattern = /^[\w.+-](?:[\w .+-]{0,22}[\w.+-])?$/;
export const accountLabel = (value: unknown): value is string =>
  typeof value === 'string' && accountPattern.test(value);

function label(value: unknown): value is string {
  return typeof value === 'string' && /^[\p{L}\p{N} .+()_-]{1,32}$/u.test(value) && !!value.trim();
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;
}

function windowFrom(value: unknown): PlanWindow | undefined {
  const w = record(value);
  if (!w || !label(w.label) || typeof w.pct !== 'number' || !Number.isFinite(w.pct) || w.pct < 0 || w.pct > 100 ||
    (w.resetsAt !== undefined && !timestamp(w.resetsAt))) return;
  return { label: w.label, pct: w.pct, ...(w.resetsAt !== undefined ? { resetsAt: w.resetsAt } : {}) };
}

/** Copy only the public fields, even if the input includes extra provider metadata. */
export function cleanMacLimits(raw: unknown, now: number): MacLimitsFrame | undefined {
  const f = record(raw);
  if (f?.t !== 'hq.limits' || !Array.isArray(f.accounts) || f.accounts.length > MAC_LIMITS_MAX_ACCOUNTS ||
    Buffer.byteLength(JSON.stringify(f)) > MAC_LIMITS_BYTES) return;
  const accounts: MacLimitsFrame['accounts'] = [];
  const seen = new Set<string>();
  for (const value of f.accounts) {
    const row = record(value);
    if (!row || !LIMITS_PROVIDERS.includes(row.provider as LimitsProvider) || !timestamp(row.at) || row.at > now + 120_000 ||
      (row.account !== undefined && !accountLabel(row.account)) || (row.plan !== undefined && !label(row.plan)) ||
      (row.error !== undefined && row.error !== true) || !Array.isArray(row.windows) || row.windows.length > MAC_LIMITS_MAX_WINDOWS) return;
    const provider = row.provider as LimitsProvider;
    const key = `${provider}:${(row.account ?? '').toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    const windows: PlanWindow[] = [];
    for (const value of row.windows) {
      const window = windowFrom(value);
      if (!window) return;
      windows.push(window);
    }
    accounts.push({ provider, account: row.account, at: Math.min(now, row.at), plan: row.plan, windows, error: row.error });
  }
  return { t: 'hq.limits', accounts };
}
