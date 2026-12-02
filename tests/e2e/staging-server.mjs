// The child gets an allow-listed environment and a disposable home from colleague-fixtures.mjs.
// The real Access verifier consumes a local public key. All other non-loopback fetches are blocked.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../../dist/server/server/config.js';
import { startServer } from '../../dist/server/server/server.js';

const [dir, home, projects] = process.argv.slice(2);
if (!process.send || !dir || home !== join(dir, 'home') || projects !== join(dir, 'projects')) throw Error('Start this child through the colleague staging harness');
const allowed = 'https://colleague-staging.cloudflareaccess.com/cdn-cgi/access/certs';
const localFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.href === allowed) return Promise.resolve(new Response(readFileSync(join(dir, 'access-certs.json')), { headers: { 'content-type': 'application/json' } }));
  if (url.protocol === 'http:' && url.hostname === '127.0.0.1') return localFetch(input, init);
  console.error(`Blocked staging network request to ${url.origin}`);
  throw Error('Staging allows loopback requests only');
};

const cfg = loadConfig(['--home', home, '--projects', projects, '--host', '127.0.0.1', '--no-open', '--weather', 'clear',
  '--cf-access', 'colleague-staging', '--cf-access-aud', 'colleague-staging']);
cfg.port = 0;
cfg.iceServers = [];
console.log('Starting the disposable Office server.');
const office = await startServer(cfg);
console.log('Listening on loopback.');
process.send({ port: office.server.address().port });
process.once('disconnect', async () => {
  try { await office.shutdown(); process.exitCode = 0; }
  catch (error) { console.error(error); process.exitCode = 1; }
  process.exit(process.exitCode);
});
