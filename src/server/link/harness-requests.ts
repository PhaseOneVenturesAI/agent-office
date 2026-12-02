import { spawn } from 'node:child_process';
import { writerEnv, type RegistrySource } from './registry-source.js';
export type Spawn = (cmd: string, args: string[], env?: NodeJS.ProcessEnv) => { kill(signal: NodeJS.Signals): void; on(event: 'exit' | 'error', fn: () => void): void };
const realSpawn: Spawn = (cmd, args, env) => spawn(cmd, args, { shell: false, stdio: 'ignore', detached: false, env });
/** Best effort: 30 s limit, output discarded, and a failure never fails the user's action. */
export function processOfficeRequests(source: RegistrySource, run: Spawn = realSpawn, timeout = 30_000): Promise<void> {
  return new Promise(resolve => {
    let child: ReturnType<Spawn>;
    try { child = run(source.harnessBin, ['office-requests'], writerEnv(source)); } catch { resolve(); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, timeout);
    timer.unref?.();
    const end = () => { clearTimeout(timer); resolve(); };
    child.on('exit', end); child.on('error', end);
  });
}
