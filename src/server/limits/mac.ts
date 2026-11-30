import type { MacLimitsWanted, MacPlanLimits } from '../../shared/protocol/mac-limits.js';
import { cleanMacLimits } from './mac-wire.js';

export interface MacLimitsViewers {
  owns(account: string): boolean;
  watching(account: string): boolean;
  publish(account: string, accounts: MacPlanLimits[]): void;
}

export class MacLimits {
  private samples = new Map<string, { owner: string; accounts: MacPlanLimits[]; received: number }>();

  constructor(private viewers?: MacLimitsViewers, private now = Date.now) {}

  request(account: string, send: (frame: MacLimitsWanted) => void) {
    if (this.viewers?.owns(account)) send({ t: 'hq.limits.wanted', wanted: this.viewers.watching(account) });
  }

  accept(node: string, owner: string, raw: unknown) {
    if (!this.viewers?.owns(owner) || !this.viewers.watching(owner)) return;
    const frame = cleanMacLimits(raw, this.now());
    if (!frame) return;
    this.samples.set(node, { owner, accounts: frame.accounts, received: this.now() });
    this.viewers.publish(owner, this.view(owner));
  }

  view(account?: string): MacPlanLimits[] {
    if (!account || !this.viewers?.owns(account)) return [];
    return [...this.samples.values()].filter(row => row.owner === account)
      .sort((a, b) => b.received - a.received)[0]?.accounts ?? [];
  }

  forget(node: string) {
    const service = this.samples.get(node);
    if (!service) return;
    this.samples.delete(node);
    if (this.viewers?.owns(service.owner)) this.viewers.publish(service.owner, this.view(service.owner));
  }
}
