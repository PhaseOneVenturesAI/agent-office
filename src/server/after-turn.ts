// The agent does not always stop when its turn does: a background task (the test suite it kicked
// off) finishes and the harness starts a follow-up turn of its own, all after the prompt resolved.
// For the ACP providers (dsh.ts, kimi.ts) that used to leave the worker reading "done" — and the
// webhook announcing it — while the terminal showed work (issue #142). This watches for updates
// that arrive once the turn has ended: they put the worker back to working, and only a quiet spell
// without one reads as genuinely done.

import type { WorkerStatus } from '../shared/protocol.js';

/** How long post-turn activity must be quiet before the worker reads as done again. */
export const AFTER_TURN_IDLE_MS = 10_000;

export class AfterTurnIdle {
  /** The last prompt's turn ended; the agent may still start turns of its own. */
  private settled = false;
  /** Post-turn activity has been reported as working and is waiting out its quiet spell. */
  private busy = false;
  private timer?: NodeJS.Timeout;

  constructor(
    private idleMs: number,
    private report: (status: Extract<WorkerStatus, 'working' | 'done'>) => void,
    /** Something else owns the status right now (a prompt in flight, an open question, the end). */
    private held: () => boolean,
  ) {}

  /** A prompt went out: its turn owns the status until it resolves. */
  prompt(): void {
    this.settled = false;
    this.busy = false;
    this.clear();
  }

  /** The prompt resolved: the turn ended, and the agent may still start turns of its own. */
  resolved(): void {
    this.settled = true;
  }

  /**
   * An update arrived outside a prompt: if the last turn had ended, the worker is working again,
   * and goes back to done only once the agent has been quiet for a spell — that later done is the
   * genuine one the webhook may announce.
   */
  update(): void {
    if (!this.settled || this.held()) return;
    if (!this.busy) {
      this.busy = true;
      this.report('working');
    }
    this.clear();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.settled || this.held()) return;
      this.busy = false;
      this.report('done');
    }, this.idleMs);
    this.timer.unref?.();
  }

  /** A question the post-turn work asked was answered: it is working again. Says if the turn had ended. */
  resumed(): boolean {
    if (!this.settled) return false;
    this.busy = false;
    this.update();
    return true;
  }

  close(): void {
    this.clear();
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
