import { execFile } from 'node:child_process';
import path from 'node:path';
import type { MacConfig } from '../../hq/local/config.js';
import { nativeEnv } from '../../cubbies/local/io.js';
import { projectRegistry } from '../project-registry.js';
import { t3Id } from './registry.js';
import { T3Error } from './token.js';
export const B9_REQUIRED = 'Starting T3 leads needs agent-harness new-project (harness B9)';
const harness = (config: MacConfig) => path.join(config.home, 'Documents/GitHub/AgentHarness/bin/agent-harness');
function command(config: MacConfig, args: string[], failure: string) {
  return new Promise<string>((resolve, reject) => {
    execFile(harness(config), args, { shell: false, timeout: 120_000, maxBuffer: 256 * 1024, env: nativeEnv(), killSignal: 'SIGKILL' },
      (error, stdout) => error ? reject(new T3Error(failure)) : resolve(stdout));
  });
}
export async function guardT3Creation(config: MacConfig) {
  if (projectRegistry(config).newProjectTransport !== 't3') return false;
  await requireB9(config); return true;
}
export async function requireB9(config: MacConfig) {
  const help = await command(config, ['new-project', '--help'], B9_REQUIRED);
  if (!['--path', '--department', '--json'].every(flag => new RegExp(`${flag}(?=[\\s=,\\[\\]<]|$)`).test(help))) throw new T3Error(B9_REQUIRED);
}
export async function startT3Project(config: MacConfig, name: string, folder: string, department?: string) {
  if (!path.isAbsolute(folder)) throw new T3Error('T3 project folder must be absolute');
  await requireB9(config);
  // Harness B9: `new-project <Name> --path <abs> --json`, or `new-project <Name> --department <Dept> --json` (path from projects.json). Never `--repo`.
  const args = department ? ['new-project', name, '--department', department, '--json'] : ['new-project', name, '--path', folder, '--json'];
  const stdout = await command(config, args, 'AgentHarness could not register the T3 lead. Check the project on your Mac before retrying.');
  try {
    const result = JSON.parse(stdout);
    if (!t3Id(result.t3ProjectId) || !t3Id(result.t3ThreadId)) throw Error();
    return { transport: 't3' as const, t3ProjectId: result.t3ProjectId as string, t3ThreadId: result.t3ThreadId as string };
  } catch { throw new T3Error('Harness new-project returned invalid T3 identifiers'); }
}
