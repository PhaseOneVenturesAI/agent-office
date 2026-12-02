import { chmodSync, lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { MacConfig } from '../hq/local/config.js';
import { canonical } from '../cubbies/local/io.js';
import { processOfficeRequests } from './harness-requests.js';
import { linkRegistryFile, optionalRegistry, readRegistrySource, registryWriteSource, requestsDir, type RegistrySource } from './registry-source.js';
export { linkRegistryFile, optionalRegistry, requestsDir } from './registry-source.js';
export interface LinkProject {
  transport?: 't3';
  t3ProjectId?: string;
  t3ThreadId?: string;
  name: string;
  path: string;
  url?: string;
  localState: 'draft' | 'present';
  leadSessionId?: string;
  office?: 'draft';
  newRequestId?: string;
  studioPromptPending?: true;
  openRequestId?: string;
}
export interface OfficeRequest { schema: 1; kind: 'new-project' | 'kicked-off' | 'add-project'; id: string; createdAt: string; project: string; folder: string; repoUrl: string | null; leadSessionId: string | null; source: 'office-link' }
export function privateRecord(file: string, value: unknown) {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory() || lstatSync(dir).isSymbolicLink()) throw Error('Unsafe record directory');
  chmodSync(dir, 0o700);
  const tmp = `${file}.${randomUUID()}.tmp`;
  try { writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' }); renameSync(tmp, file); }
  finally { try { unlinkSync(tmp); } catch { /* renamed */ } }
}
export function mergeRegistries(harness: RegistrySource['registry'], link: RegistrySource['registry']): RegistrySource['registry'] {
  const primary = harness?.projects ?? {}, secondary = link?.projects ?? {};
  const entries = Object.entries(primary) as [string, any][];
  const projects = Object.fromEntries(Object.entries(secondary).filter(([name, p]: [string, any]) => !entries.some(([n, h]) => n.toLowerCase() === name.toLowerCase() || h?.path === p?.path || (canonical(h?.path) && canonical(h?.path) === canonical(p?.path)))));
  return { ...harness, projects: { ...projects, ...primary } };
}
export function projectRegistry(config: MacConfig, source = readRegistrySource(config)) {
  return source.source === 'legacy' ? mergeRegistries(source.registry, optionalRegistry(linkRegistryFile(config.home))) : source.registry;
}
export function saveProject(config: MacConfig, project: LinkProject) {
  const registry = optionalRegistry(linkRegistryFile(config.home));
  privateRecord(linkRegistryFile(config.home), { projects: { ...registry.projects, [project.name]: project } });
}
export function writeRequest(config: MacConfig, expected: RegistrySource, kind: OfficeRequest['kind'], id: string, p: LinkProject) {
  const source = registryWriteSource(config, expected);
  const request: OfficeRequest = { schema: 1, kind, id, createdAt: new Date().toISOString(), project: p.name, folder: path.basename(p.path), repoUrl: p.url ?? null, leadSessionId: p.leadSessionId ?? null, source: 'office-link' };
  privateRecord(path.join(requestsDir(config.home, source), `${id}.json`), request);
  // Register it now rather than waiting; never awaited, never fails the action.
  void processOfficeRequests(source);
  return request;
}
