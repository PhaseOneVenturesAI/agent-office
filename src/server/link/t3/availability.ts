import type { MacConfig } from '../../hq/local/config.js';
import { projectRegistry } from '../project-registry.js';
import { readT3Token, T3Error } from './token.js';
/** Fail closed until the send/create contract discrepancy is resolved by the lead. */
export function requireT3Send(home: string): never {
  readT3Token(home);
  throw new T3Error('T3 sending is awaiting contract confirmation; open this lead in T3');
}
export function guardT3Creation(config: MacConfig) {
  if (projectRegistry(config).newProjectTransport !== 't3') return;
  readT3Token(config.home);
  throw new T3Error('T3 project creation needs the harness new-project command or a registered T3 project');
}
