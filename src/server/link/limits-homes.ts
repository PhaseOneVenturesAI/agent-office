import { existsSync } from 'node:fs';
import path from 'node:path';
import { LIMITS_PROVIDERS, type LimitsProvider } from '../../shared/protocol/usage.js';
import { MAC_LIMITS_MAX_ACCOUNTS } from '../../shared/protocol/mac-limits.js';
import { canonical, jsonFile, nativeEnv } from '../cubbies/local/io.js';
import { codexSignedIn, kimiSignedIn } from '../signin-flows.js';
import { accountLabel } from '../limits/mac-wire.js';
import { childEnv } from '../workers/env.js';

interface Home { provider: LimitsProvider; dir: string; account?: string }

function configuredHomes(home: string): Home[] {
  try {
    const rows = jsonFile(path.join(home, '.agent-office/link/config.json'), 8192)?.limitsHomes;
    if (!Array.isArray(rows)) return [];
    return rows.slice(0, MAC_LIMITS_MAX_ACCOUNTS).flatMap(row => {
      if (!row || !LIMITS_PROVIDERS.includes(row.provider) || typeof row.home !== 'string' || !accountLabel(row.label)) return [];
      const dir = row.home.startsWith('~/') ? path.join(home, row.home.slice(2)) : row.home;
      return path.isAbsolute(dir) ? [{ provider: row.provider, dir, account: row.label }] : [];
    });
  } catch { return []; }
}

function claudeAccount(file: string) {
  try {
    const email = jsonFile(file, 2 * 1024 * 1024)?.oauthAccount?.emailAddress;
    const local = typeof email === 'string' && email.includes('@') ? email.split('@')[0] : undefined;
    return accountLabel(local) ? local : undefined;
  } catch { return undefined; }
}

export function limitsHomes(home: string): Home[] {
  const claude = path.join(home, '.claude');
  const defaults: Home[] = [
    { provider: 'claude', dir: claude },
    { provider: 'claude', dir: path.join(home, '.claude-info') },
    { provider: 'codex', dir: path.join(home, '.codex') },
    { provider: 'kimi', dir: path.join(home, '.kimi-code') },
  ];
  const configured = new Map(configuredHomes(home).map(row => [`${row.provider}:${canonical(row.dir) ?? row.dir}`, row]));
  const seen = new Set<string>(), labels = new Set<string>();
  return [...defaults, ...configured.values()].flatMap(row => {
    const dir = canonical(row.dir);
    const key = `${row.provider}:${dir ?? row.dir}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const isDefaultClaude = row.dir === claude;
    const config = isDefaultClaude ? path.join(home, '.claude.json') : path.join(row.dir, '.claude.json');
    const installed = row.provider === 'claude' ? !!dir || existsSync(config)
      : row.provider === 'codex' ? codexSignedIn(row.dir) : kimiSignedIn(row.dir);
    if (!installed) return [];
    const fallback = row.provider === 'claude'
      ? isDefaultClaude ? 'default' : row.dir === defaults[1].dir ? 'info' : 'extra'
      : undefined;
    const base = configured.get(key)?.account ?? (row.provider === 'claude' ? claudeAccount(config) ?? fallback : fallback);
    let account = base;
    for (let n = 2; labels.has(`${row.provider}:${account?.toLowerCase() ?? ''}`); n++) {
      account = `${(base ?? 'account').slice(0, 20)}-${n}`;
    }
    labels.add(`${row.provider}:${account?.toLowerCase() ?? ''}`);
    return [{ ...row, account }];
  }).slice(0, MAC_LIMITS_MAX_ACCOUNTS);
}

/** Use the local login for each CLI, including Claude's normal default-home lookup. */
export function limitsEnv(home: string, source: Home): Record<string, string> {
  const env = nativeEnv(childEnv()) as Record<string, string>;
  for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CODEX_API_KEY', 'KIMI_API_KEY', 'KIMI_CODE_BASE_URL', 'KIMI_CODE_HOME']) delete env[key];
  env.HOME = home;
  if (source.provider === 'claude' && source.dir !== path.join(home, '.claude')) env.CLAUDE_CONFIG_DIR = source.dir;
  if (source.provider === 'codex') env.CODEX_HOME = source.dir;
  if (source.provider === 'kimi') env.KIMI_CODE_HOME = source.dir;
  return env;
}
