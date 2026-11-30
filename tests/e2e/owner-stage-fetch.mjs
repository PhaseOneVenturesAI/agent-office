// Only the staging link loads this preloader. Rewrite the fixed MCP endpoint to the loopback
// relay so the production client can run in an empty HOME with a synthetic, run-local grant.
import assert from 'node:assert/strict';
const url = new URL(process.env.OWNER_STAGE_RELAY);
assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && url.pathname === '/mcp');
const office = new URL(process.env.OWNER_STAGE_ORIGIN);
assert.ok(office.protocol === 'http:' && office.hostname === '127.0.0.1' && office.port);
const actualFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (input === 'http://127.0.0.1:3773/mcp') return actualFetch(url, init);
  if (input === `${office.origin}/api/mac-link/pair`) {
    const headers = new Headers(init.headers);
    headers.set('x-office-staging-attestation', process.env.OWNER_STAGE_PAIR_ATTESTATION);
    return actualFetch(input, { ...init, headers });
  }
  return actualFetch(input, init);
};
