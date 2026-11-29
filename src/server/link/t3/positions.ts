import path from 'node:path';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { privateRecord } from '../project-registry.js';
import { T3Error } from './token.js';
import { t3Id } from './registry.js';
/** Only threadId → lastPosition. No prompts, replies, credentials, or session metadata. */
export class Positions {
  private values: Record<string, number> = Object.create(null);
  readonly file: string;
  constructor(home: string) {
    this.file = path.join(home, '.agent-office/link/t3-positions.json');
    let fd: number | undefined;
    try {
      fd = openSync(this.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 256 * 1024 || (stat.mode & 0o777) !== 0o600 || process.getuid && stat.uid !== process.getuid()) throw Error();
      const raw = JSON.parse(readFileSync(fd, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error();
      for (const [id, position] of Object.entries(raw)) {
        if (!t3Id(id) || !Number.isSafeInteger(position) || (position as number) < -1) throw Error();
        this.values[id] = position as number;
      }
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new T3Error('Cannot safely read T3 reply positions'); }
    finally { if (fd !== undefined) closeSync(fd); }
  }
  get(id: string) { return this.values[id] ?? -1; }
  set(id: string, position: number) {
    if (!t3Id(id) || !Number.isSafeInteger(position) || position < -1) throw new T3Error('Invalid T3 reply position');
    if (position < this.get(id)) throw new T3Error('T3 reply position moved backwards');
    this.values[id] = position; privateRecord(this.file, this.values);
  }
}
