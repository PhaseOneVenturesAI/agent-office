import path from 'node:path';
import { MAC_LIMITS_LEASE_MS, MAC_LIMITS_MAX_WINDOWS, MAC_LIMITS_POLL_MS, type MacLimitsFrame, type MacPlanLimits } from '../../shared/protocol/mac-limits.js';
import type { LimitsProvider } from '../../shared/protocol/usage.js';
import { claudeLimits } from '../limits/claude.js';
import { codexLimits } from '../limits/codex.js';
import { kimiLimits } from '../limits/kimi.js';
import { cleanMacLimits } from '../limits/mac-wire.js';
import type { LimitsRead } from '../limits/reader.js';
import { resolveCommand } from '../workers/process.js';
import { limitsEnv, limitsHomes } from './limits-homes.js';

export interface LimitSource {
  key: string;
  provider: LimitsProvider;
  account?: string;
  read: LimitsRead;
  missing?: true;
}

export function macLimitSources(home: string, find = resolveCommand, previous: LimitSource[] = []) {
  return limitsHomes(home).map(({ provider, dir, account }): LimitSource => {
    const key = `${provider}:${dir}`;
    const existing = previous.find(source => source.key === key);
    if (existing && !existing.missing) return { ...existing, account };
    const env = limitsEnv(home, { provider, dir });
    const bin = provider === 'kimi' ? null : find(path.join(home, '.local/bin', provider)) ?? find(provider);
    const read = provider === 'kimi' ? kimiLimits(env)
      : !bin ? async () => null
      : provider === 'claude' ? claudeLimits(bin, env) : codexLimits(bin, env);
    return { key, provider, account, read, ...(!bin && provider !== 'kimi' ? { missing: true as const } : {}) };
  });
}

export class LinkLimits {
  private wantedUntil = 0;
  private nextRead = 0;
  private pending?: MacLimitsFrame;
  private running = false;
  private last = new Map<string, MacPlanLimits>();

  constructor(private sources: () => LimitSource[], private send: (frame: MacLimitsFrame) => boolean | void,
    private now = Date.now) {}

  receive(raw: unknown) {
    const frame = raw as { t?: string; wanted?: unknown } | null;
    if (frame?.t !== 'hq.limits.wanted' || typeof frame.wanted !== 'boolean') return;
    this.wantedUntil = frame.wanted ? this.now() + MAC_LIMITS_LEASE_MS : 0;
    if (frame.wanted) return this.poll();
  }

  disconnected() { this.wantedUntil = 0; }

  private flush() {
    if (!this.pending || this.now() >= this.wantedUntil) return;
    try {
      if (this.send(this.pending) !== false) this.pending = undefined;
    } catch { /* retry on the next lease */ }
  }

  async poll() {
    this.flush();
    if (this.running || this.now() >= this.wantedUntil || this.now() < this.nextRead) return;
    this.running = true;
    this.nextRead = this.now() + MAC_LIMITS_POLL_MS;
    try {
      const sources = this.sources();
      const readings = await Promise.all(sources.map(async ({ key, provider, account, read }) => {
        const prior = this.last.get(key);
        try {
          const plan = await read();
          if (plan) {
            const candidate = { ...plan, windows: plan.windows.slice(0, MAC_LIMITS_MAX_WINDOWS), provider, account };
            const clean = cleanMacLimits({ t: 'hq.limits', accounts: [candidate] }, this.now());
            if (clean) return clean.accounts[0];
          }
        } catch { /* failed provider reads stay local */ }
        return { at: this.now(), windows: [], ...prior, provider, account, error: true as const };
      }));
      this.last = new Map(sources.map((row, i) => [row.key, readings[i]]));
      this.pending = { t: 'hq.limits', accounts: readings.filter(row => row.windows.length || row.error) };
      this.flush();
    } catch { /* discovery failures stay local; retry on the next poll */ }
    finally { this.running = false; }
  }
}
