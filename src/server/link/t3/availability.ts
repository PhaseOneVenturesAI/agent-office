import { execFile } from 'node:child_process';
import path from 'node:path';
import type { MacConfig } from '../../hq/local/config.js';
import { nativeEnv } from '../../cubbies/local/io.js';
import { registryWriteSource, writerEnv, type RegistrySource } from '../registry-source.js';
import { t3Id } from './registry.js';
import { T3Error } from './token.js';
export const B9_REQUIRED = 'Starting T3 leads needs agent-harness new-project (harness B9)';
function command(source: RegistrySource, args: string[], failure: string) {
  return new Promise<string>((resolve, reject) => {
    execFile(source.harnessBin, args, { shell: false, timeout: 120_000, maxBuffer: 256 * 1024, env: writerEnv(source) ?? nativeEnv(), killSignal: 'SIGKILL' },
      (error, stdout) => error ? reject(new T3Error(failure)) : resolve(stdout));
  });
}
export async function guardT3Creation(source: RegistrySource) {
  if (source.registry?.newProjectTransport !== 't3') return false;
  await requireB9(source); return true;
}
async function requireB9(source: RegistrySource) {
  const help = await command(source, ['new-project', '--help'], B9_REQUIRED);
  if (!['--path', '--department', '--json'].every(flag => new RegExp(`${flag}(?=[\\s=,\\[\\]<]|$)`).test(help))) throw new T3Error(B9_REQUIRED);
}
export async function startT3Project(config: MacConfig, name: string, folder: string, department?: string, expected?: RegistrySource) {
  if (!path.isAbsolute(folder)) throw new T3Error('T3 project folder must be absolute');
  const source = registryWriteSource(config, expected);
  await requireB9(source);
  // Harness B9: `new-project <Name> --path <abs> --json`, or `new-project <Name> --department <Dept> --json` (path from projects.json). Never `--repo`.
  const args = department ? ['new-project', name, '--department', department, '--json'] : ['new-project', name, '--path', folder, '--json'];
  const writerName = source.source === 'legacy' ? 'AgentHarness' : 'HarnessNext';
  const stdout = await command(registryWriteSource(config, source), args, `${writerName} could not register the T3 lead. Check the project on your Mac before retrying.`);
  try {
    const result = JSON.parse(stdout);
    if (!t3Id(result.t3ProjectId) || !t3Id(result.t3ThreadId)) throw Error();
    return { transport: 't3' as const, t3ProjectId: result.t3ProjectId as string, t3ThreadId: result.t3ThreadId as string };
  } catch { throw new T3Error('Harness new-project returned invalid T3 identifiers'); }
}
