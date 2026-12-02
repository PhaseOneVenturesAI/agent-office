import { accessSync, closeSync, constants, existsSync, fstatSync, lstatSync, openSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { registryStatusText, type RegistryStatus } from '../../shared/protocol/registry-status.js';
import { jsonFile, nativeEnv } from '../cubbies/local/io.js';

type Config = { home: string; projectsFile: string };
type Registry = { projects: Record<string, any>; newProjectTransport?: unknown; cofounder?: any };
export type RegistrySource = {
  source: 'legacy' | 'harnessnext'; projectsFile: string; harnessBin: string; stateDir: string;
  registry: Registry; hasLegacyCopy: boolean;
};
export class RegistrySourceError extends Error {
  constructor(readonly status: RegistryStatus) { super(registryStatusText[status]); }
}

const limit = 256 * 1024;
const legacyCheckout = (home: string) => path.join(home, 'Documents/GitHub/AgentHarness');
const legacyWriter = (home: string) => path.join(legacyCheckout(home), 'bin/agent-harness');
const legacyFiles = (home: string) => [path.join(legacyCheckout(home), 'projects.json'), path.join(home, 'Documents/AgentHarness/projects.json')] as const;
export function registryFile(home: string): string {
  const [current, old] = legacyFiles(home);
  return existsSync(current) || !existsSync(old) ? current : old;
}
const stateDir = (home: string, harness: string) => path.join(home, 'Library/Application Support', harness);
export const requestsDir = (home: string, source?: RegistrySource) => path.join(source?.stateDir ?? stateDir(home, 'AgentHarness'), 'office-requests');
export const linkRegistryFile = (home: string) => path.join(home, '.agent-office/link/projects.json');
export function optionalRegistry(file: string): Registry {
  return existsSync(file) ? jsonFile(file, limit) : { projects: {} };
}

const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const identityFields = ['path', 't3ThreadId', 'transport', 'localState'] as const;
function checkedRegistry(value: unknown): Registry {
  if (!record(value) || !record(value.projects) || !Object.values(value.projects).every(record)) throw Error('Invalid projects map');
  return value as Registry;
}

/** O_NOFOLLOW protects the opened file; reject symlinks in its parent path as well. */
function checkParents(file: string, stop?: string) {
  const parent = path.dirname(file);
  if (parent === file || parent === stop) return;
  checkParents(parent, stop);
  if (!lstatSync(parent).isDirectory()) throw Error('Unsafe registry directory');
}
function targetPath(home: string, value: unknown) {
  if (typeof value !== 'string' || value.includes('\0')) throw Error('Invalid registry path');
  const file = value.startsWith('~/') ? `${home}/${value.slice(2)}` : value;
  if (!path.isAbsolute(file) || file !== path.normalize(file)) throw Error('Expected a normalized absolute path');
  return file;
}
function descriptor(home: string) {
  const file = path.join(home, '.agent-office/link/registry-source.json');
  try {
    checkParents(file, home);
    const value = jsonFile(file, 4096, stat => {
      if ((stat.mode & 0o7777) !== 0o600 || stat.uid !== process.getuid?.()) throw Error('Unsafe descriptor permissions');
    });
    if (!record(value) || Object.keys(value).length !== 3 || value.source !== 'harnessnext') throw Error('Invalid registry descriptor');
    const projectsFile = targetPath(home, value.projectsFile), harnessBin = targetPath(home, value.harnessBin);
    if (legacyFiles(home).includes(projectsFile) || harnessBin === legacyWriter(home)) throw Error('Expected successor paths');
    return { projectsFile, harnessBin };
  } catch (error) {
    if (!absent(error)) throw new RegistrySourceError('registry-descriptor');
  }
}

export function usesLegacyRegistry(home: string) {
  try { return !descriptor(home); }
  catch { return false; }
}

function checkWriter(file: string) {
  try {
    checkParents(file);
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) throw Error('Expected a regular executable');
      accessSync(file, constants.X_OK);
      const current = lstatSync(file);
      if (!current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino) throw Error('Writer changed during validation');
    } finally { closeSync(fd); }
  } catch { throw new RegistrySourceError('registry-writer'); }
}

function readRegistry(file: string) {
  checkParents(file);
  return checkedRegistry(jsonFile(file, limit));
}
const lastConflict = new Map<string, string>();
function legacyCopy(config: Config, registry: Registry) {
  let found = false;
  const differences = new Map<string, Set<string>>();
  for (const file of new Set([config.projectsFile, ...legacyFiles(config.home)])) {
    let legacy: Registry;
    try { legacy = readRegistry(file); }
    catch (error) { if (absent(error)) continue; throw new RegistrySourceError('registry-legacy'); }
    found = true;
    for (const name of new Set([...Object.keys(legacy.projects), ...Object.keys(registry.projects)])) {
      const fields = !Object.hasOwn(legacy.projects, name) || !Object.hasOwn(registry.projects, name) ? ['name'] :
        identityFields.filter(key => !isDeepStrictEqual(legacy.projects[name][key], registry.projects[name][key]));
      if (fields.length) differences.set(name, new Set([...(differences.get(name) ?? []), ...fields]));
    }
  }
  if (differences.size) {
    const keys = JSON.stringify([...differences].map(([project, fields]) => [project, [...fields]]));
    if (lastConflict.get(config.home) !== keys) console.warn(`[Mac link] ${registryStatusText['registry-conflict']}. Differing keys: ${keys}`);
    lastConflict.set(config.home, keys);
    throw new RegistrySourceError('registry-conflict');
  }
  lastConflict.delete(config.home);
  return found;
}

/** Resolve on each observation; a bad descriptor or either unavailable successor dependency blocks the link. */
export function readRegistrySource(config: Config): RegistrySource {
  const selected = descriptor(config.home);
  if (!selected) {
    lastConflict.delete(config.home);
    return { source: 'legacy', projectsFile: config.projectsFile, harnessBin: legacyWriter(config.home),
      stateDir: stateDir(config.home, 'AgentHarness'), registry: optionalRegistry(config.projectsFile), hasLegacyCopy: false };
  }
  let registry: Registry;
  try { registry = readRegistry(selected.projectsFile); }
  catch { throw new RegistrySourceError('registry-unavailable'); }
  const hasLegacyCopy = legacyCopy(config, registry);
  checkWriter(selected.harnessBin);
  return { source: 'harnessnext', ...selected, stateDir: stateDir(config.home, 'HarnessNext'), registry, hasLegacyCopy };
}

export function registryWriteSource(config: Config, expected?: RegistrySource) {
  const current = readRegistrySource(config);
  if (current.hasLegacyCopy) throw new RegistrySourceError('registry-copy');
  if (expected && (current.source !== expected.source || current.projectsFile !== expected.projectsFile || current.harnessBin !== expected.harnessBin)) {
    throw Error('Mac project registry source changed; check the project on your Mac before retrying');
  }
  return current;
}

export function writerEnv(source: RegistrySource): NodeJS.ProcessEnv | undefined {
  if (source.source === 'harnessnext') return { ...nativeEnv(), AGENT_HARNESS_PROJECTS: source.projectsFile, AGENT_HARNESS_STATE: source.stateDir };
}
