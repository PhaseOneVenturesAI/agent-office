import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import { LeadError } from '../../cubbies/local/lead.js';

export class T3Error extends LeadError {}
export const tokenFile = (home: string) => path.join(home, '.agent-office/link/t3-token');
/** The capability never enters an error, log, registry, or office frame. */
export function readT3Token(home: string): string {
  let fd: number;
  try { fd = openSync(tokenFile(home), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new T3Error("T3 isn't connected on this Mac");
    throw new T3Error('T3 token must be a readable regular file, not a link');
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || process.getuid && stat.uid !== process.getuid()) throw new T3Error('T3 token must be a regular file owned by you');
    if ((stat.mode & 0o777) !== 0o600) throw new T3Error('T3 token needs mode 0600; run chmod 600 ~/.agent-office/link/t3-token');
    if (stat.size > 4096) throw new T3Error('T3 token file is too large');
    const bytes = Buffer.alloc(4097), size = readSync(fd, bytes, 0, bytes.length, 0);
    const token = bytes.subarray(0, size).toString('utf8').trim();
    if (!token || size > 4096 || !/^[\x21-\x7e]+$/.test(token)) throw new T3Error('T3 token file must contain one bearer token');
    return token;
  } finally { closeSync(fd); }
}
