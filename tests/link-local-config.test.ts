import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectScope } from '../src/server/cubbies/local/config.js';
import { projectLock } from '../src/server/cubbies/local/lock.js';
import { nativeEnv } from '../src/server/cubbies/local/io.js';

const session = '12345678-1234-1234-1234-123456789abc';
function fixture(t: any) {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'link-local-config-')));
  const project = path.join(home, 'repo'), worktree = path.join(home, 'worktree'), common = path.join(project, '.git');
  mkdirSync(common, { recursive: true }); mkdirSync(worktree);
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const execute = async (_bin: string, args: string[]) => args.includes('--show-toplevel') ? project
    : args.includes('--git-common-dir') ? common : `worktree ${project}\0branch refs/heads/main\0\0worktree ${worktree}\0branch refs/heads/feature\0\0`;
  const registry = (entry: any) => { const dir = path.join(home, 'Documents/AgentHarness'); mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, 'projects.json'), JSON.stringify({ projects: { Example: { path: project, ...entry } } })); };
  return { home, project, worktree, execute, registry };
}

test('project lock excludes another connector, recovers dead PID and releases only its owner marker', (t) => {
  const f = fixture(t), state = path.join(f.home, 'state');
  const release = projectLock(state);
  assert.throws(() => projectLock(state), /busy/); release();
  mkdirSync(path.join(state, 'lead.lock'));
  writeFileSync(path.join(state, 'lead.lock', '99999-12345678-1234-1234-1234-123456789abc'), '');
  const recovered = projectLock(state, (pid) => pid !== 99999); recovered();
  const final = projectLock(state); final();
});

test('native environment strips API routing and inherited approval overrides, preserving local profile paths', () => {
  const env = nativeEnv({ PATH: '/bin', HOME: '/home', ANTHROPIC_API_KEY: 'secret', OPENAI_BASE_URL: 'https://secret',
    CLAUDE_CODE_PERMISSION_MODE: 'bypassPermissions', CLAUDECODE: '1', CLAUDE_CONFIG_DIR: '/native', AGENT_OFFICE_NODE_TOKEN: 'secret' });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/home', CLAUDE_CONFIG_DIR: '/native' });
});

test('the harness registry is read from ~/Documents/GitHub/AgentHarness, falling back to ~/Documents/AgentHarness', async (t) => {
  const { registryFile } = await import('../src/server/cubbies/local/config.js');
  const f = fixture(t);
  assert.equal(registryFile(f.home), path.join(f.home, 'Documents/GitHub/AgentHarness/projects.json'), 'new location when neither exists');
  f.registry({ leadSessionId: session });
  assert.equal(registryFile(f.home), path.join(f.home, 'Documents/AgentHarness/projects.json'), 'old location while only it exists');
  const dir = path.join(f.home, 'Documents/GitHub/AgentHarness'); mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'projects.json'), JSON.stringify({ projects: { Example: { path: f.project, leadThreadId: session } } }));
  assert.equal(registryFile(f.home), path.join(dir, 'projects.json'), 'new location wins once it exists');
  const scope = await projectScope(f.project, f.execute);
  assert.deepEqual(scope.roots, [f.project, f.worktree]);
  assert.equal(scope.branches.get(f.worktree), 'feature');
  await assert.rejects(projectScope(f.worktree, f.execute), /repository\/worktree root/);
});
