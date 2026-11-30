import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonical, run, type Run } from './io.js';

export interface LocalConfig {
  project: string; roots: string[]; state: string; session: string;
  executable: string; claudeHome: string; fresh: boolean;
}

export async function projectScope(project: string, execute: Run = run) {
  const resolved = canonical(project);
  if (!resolved) throw new Error('Local project folder does not exist');
  const top = canonical((await execute('git', ['rev-parse', '--show-toplevel'], resolved)).trim());
  if (top !== resolved) throw new Error('--project must be an actual repository/worktree root');
  const output = await execute('git', ['worktree', 'list', '--porcelain', '-z'], resolved);
  const branches = new Map<string, string>();
  let root: string | undefined;
  for (const field of output.split('\0')) {
    if (field.startsWith('worktree ')) { root = canonical(field.slice(9)); if (root) branches.set(root, ''); }
    else if (root && field.startsWith('branch ')) branches.set(root, field.slice(7).replace(/^refs\/heads\//, ''));
  }
  if (!branches.has(resolved) || branches.size > 512) throw new Error('Cannot verify project worktrees');
  return { project: resolved, roots: [...branches.keys()], branches };
}

/** The AgentHarness project registry: ~/Documents/GitHub/AgentHarness since 2026-11-27, with the old ~/Documents/AgentHarness as a fallback. */
export function registryFile(home = os.homedir()): string {
  const current = path.join(home, 'Documents/GitHub/AgentHarness/projects.json');
  const old = path.join(home, 'Documents/AgentHarness/projects.json');
  return existsSync(current) || !existsSync(old) ? current : old;
}
