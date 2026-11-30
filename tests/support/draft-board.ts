import { DRAFT_LIMITS } from '../../src/shared/protocol/drafts.js';
import type { DesignImage } from '../../src/server/drafts/image-format.js';
export const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
export function pngChunk(type: string, data: Buffer) {
  const b = Buffer.alloc(data.length + 12); b.writeUInt32BE(data.length); b.write(type, 4); data.copy(b, 8); return b;
}
export const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 2, 0, 3, 1, 1, 0x11, 0,
  0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x22, 0xff, 0, 0x33, 0xff, 0xd9]);
export function webpChunk(type: string, data: Buffer) {
  const b = Buffer.alloc(data.length + 8 + (data.length & 1)); b.write(type); b.writeUInt32LE(data.length, 4); data.copy(b, 8); return b;
}
export function webp(...chunks: Buffer[]) {
  const b = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP'), ...chunks]); b.writeUInt32LE(b.length - 8, 4); return b;
}
export function socket() {
  const events = new Map<string, Function[]>();
  return { readyState: 1, bufferedAmount: 0, sent: [] as any[],
    on(e: string, fn: Function) { events.set(e, [...events.get(e) ?? [], fn]); },
    send(raw: string) { this.sent.push(JSON.parse(raw)); },
    frame(frame: unknown) { for (const fn of events.get('message') ?? []) fn(Buffer.from(JSON.stringify(frame))); },
    close() { this.readyState = 3; for (const fn of events.get('close') ?? []) fn(); },
  };
}
export function imageFrames(image: DesignImage) {
  const b = image.bytes.toString('base64'), total = Math.ceil(b.length / DRAFT_LIMITS.chunk);
  return Array.from({ length: total }, (_, index) => ({ hash: image.meta.hash,
    mime: image.meta.mime, index, total, data: b.slice(index * DRAFT_LIMITS.chunk, (index + 1) * DRAFT_LIMITS.chunk) }));
}
