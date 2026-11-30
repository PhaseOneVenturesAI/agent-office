import type { LimitsProvider, PlanLimits } from './usage.js';

export const MAC_LIMITS_POLL_MS = 120_000;
export const MAC_LIMITS_LEASE_MS = 45_000;
export const MAC_LIMITS_STALE_MS = 300_000;
export const MAC_LIMITS_MAX_ACCOUNTS = 12;
export const MAC_LIMITS_MAX_WINDOWS = 8;

export interface MacPlanLimits extends PlanLimits {
  provider: LimitsProvider;
  account?: string;
  error?: true;
}

export interface MacLimitsFrame {
  t: 'hq.limits';
  accounts: MacPlanLimits[];
}

export interface MacLimitsWanted {
  t: 'hq.limits.wanted';
  wanted: boolean;
}
