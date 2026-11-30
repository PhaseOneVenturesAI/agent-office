import { T3Error } from './token.js';
import { PAIR_AGAIN, readGrant } from './oauth.js';

/** T3 answered with a JSON-RPC error: the connection itself is fine. */
export class T3RpcError extends T3Error {}
export const T3_ENDPOINT = 'http://127.0.0.1:3773/mcp';
/** T3 0.1.13 rejects 2025-03-26 with -32022; it supports 2025-06-18 and 2026-07-28. */
export const MCP_VERSION = '2025-06-18';
export const EVENTS_VERSION = '2026-07-28';
const EVENTS_META = {
  'io.modelcontextprotocol/protocolVersion': EVENTS_VERSION,
  'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/events': {} } },
  'io.modelcontextprotocol/clientInfo': { name: 'agent-office-link', version: '1' },
};
const MAX_BYTES = 4 * 1024 * 1024;
interface Rpc { id?: number; result?: any; error?: unknown; method?: string; params?: any }
/** Minimal Streamable HTTP client. No redirects, discovery URLs, CLI, or subscription stream. */
export class T3Client {
  private session?: string;
  private version = MCP_VERSION;
  private sequence = 0;
  private initializing?: Promise<void>;
  private generation = 0;
  private notifications: Rpc[] = [];
  drainNotifications() { return this.notifications.splice(0); }
  constructor(private home: string, private endpoint = T3_ENDPOINT) {
    if (endpoint !== T3_ENDPOINT && !process.env.NODE_TEST_CONTEXT) throw new T3Error('T3 endpoint is fixed to localhost');
    const url = new URL(endpoint);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.pathname !== '/mcp' || url.search || url.hash) throw new T3Error('Invalid T3 test endpoint');
  }
  get epoch() { return this.generation; }
  reset() { this.session = undefined; this.initializing = undefined; this.generation++; }
  private async post(method: string, params?: unknown, notification = false, extraHeaders: Record<string, string> = {}): Promise<any> {
    const token = readGrant(this.home).accessToken, id = notification ? undefined : ++this.sequence;
    try {
      const response = await fetch(this.endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': this.version, 'Mcp-Method': method, ...(this.session ? { 'Mcp-Session-Id': this.session } : {}), ...extraHeaders },
        body: JSON.stringify({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), method, ...(params === undefined ? {} : { params }) }),
      });
      if (response.status === 401) { await response.body?.cancel(); throw new T3Error(PAIR_AGAIN); }
      if (!response.ok) { await response.body?.cancel(); throw new T3Error('Could not reach T3 on this Mac'); }
      const session = response.headers.get('mcp-session-id');
      if (session) this.session = session;
      if (notification) { await response.body?.cancel(); return; }
      const reader = response.body?.getReader();
      if (!reader) throw Error();
      let buffer = '', bytes = 0;
      const decoder = new TextDecoder(), sse = response.headers.get('content-type')?.includes('text/event-stream');
      const result = (rpc: Rpc) => { if (rpc.error || !('result' in rpc)) throw new T3RpcError('T3 refused the request'); return rpc.result; };
      try {
        while (true) {
          const chunk = await reader.read();
          bytes += chunk.value?.byteLength ?? 0;
          if (bytes > MAX_BYTES) throw Error();
          buffer += decoder.decode(chunk.value, { stream: !chunk.done });
          if (sse) {
            buffer = buffer.replace(/\r\n/g, '\n');
            let boundary: number;
            while ((boundary = buffer.indexOf('\n\n')) >= 0) {
              const event = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
              const data = event.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
              if (data) {
                const rpc = JSON.parse(data) as Rpc;
                if (rpc.id === id) return result(rpc);
                if (rpc.method?.startsWith('notifications/events/')) {
                  this.notifications.push(rpc);
                  if (this.notifications.length > 1000) this.notifications = [{ method: 'notifications/events/active', params: { truncated: true } }];
                }
              }
            }
          }
          if (chunk.done) break;
        }
        if (!sse) { const rpc = JSON.parse(buffer) as Rpc; if (rpc.id === id) return result(rpc); }
        throw Error();
      } finally { await reader.cancel().catch(() => {}); }
    } catch (e) {
      // A JSON-RPC error (an unsupported method, say) leaves the session usable; only transport failures reset it.
      if (!(e instanceof T3RpcError)) this.reset();
      // The server and fetch errors may echo credentials or raw messages. Never expose them.
      throw e instanceof T3Error ? e : new T3Error('Could not read the T3 response');
    }
  }
  private async ready() {
    if (!this.initializing) this.initializing = (async () => {
      this.version = MCP_VERSION;
      const init = await this.post('initialize', { protocolVersion: MCP_VERSION, capabilities: {}, clientInfo: { name: 'agent-office-link', version: '1' } });
      // Later requests carry the version T3 negotiated (T3 0.1.13 supports 2025-06-18 and newer).
      if (typeof init?.protocolVersion === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(init.protocolVersion)) this.version = init.protocolVersion;
      await this.post('notifications/initialized', undefined, true);
    })();
    try { await this.initializing; } catch (e) { this.reset(); throw e; }
  }
  async rpc<T>(method: string, params: Record<string, unknown>): Promise<T> {
    await this.ready();
    if (!method.startsWith('events/')) return this.post(method, params);
    // T3's events extension (MilestoneEvents) speaks protocol 2026-07-28 per request: the method and event name
    // ride in headers, and client capabilities ride in params._meta. Session tools stay on the negotiated version.
    const name = typeof params.name === 'string' ? params.name : '';
    return this.post(method, { ...params, _meta: EVENTS_META }, false,
      { 'MCP-Protocol-Version': EVENTS_VERSION, ...(name ? { 'Mcp-Name': name } : {}) });
  }
  async call<T>(name: string, args: Record<string, unknown>): Promise<T> {
    await this.ready();
    const result = await this.post('tools/call', { name, arguments: args });
    if (result?.isError) throw new T3Error('T3 could not complete the request');
    if (result?.structuredContent) return result.structuredContent as T;
    try {
      const text = result?.content?.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
      return JSON.parse(text) as T;
    } catch { throw new T3Error('T3 returned an invalid tool result'); }
  }
}
const clients = new Map<string, T3Client>();
export function t3Client(home: string) { let client = clients.get(home); if (!client) { client = new T3Client(home); clients.set(home, client); } return client; }
