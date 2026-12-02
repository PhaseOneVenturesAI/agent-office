// People in the office: walking about, reaching for things, sitting, carrying issue cards, emotes,
// their name and look, what they have open, voice and screen sharing, and chat.
import type { ChatLine, PresenceClientMsg } from '../../../shared/protocol.js';
import { PUNCH_REACH } from '../../../shared/protocol.js';
import { seatHereOn } from '../../../shared/maps/index.js';
import { sanitizeLook } from '../../../shared/avatar.js';
import { EMOTE_BY_ID, isEmote } from '../../../shared/emotes.js';
import { ROOF, isDrink } from '../../../shared/rooftop.js';
import { isBarGame } from '../../../shared/bargames.js';
import { throttle } from '../../office/client.js';
import { COLOR_RE, issueNumber, num, str } from '../../office/input.js';
import type { HandlerMap } from './types.js';

export const presenceHandlers = {
  move(ctx, c, msg) {
    const p = c.peer;
    p.x = num(msg.x);
    p.y = num(msg.y);
    p.z = num(msg.z);
    p.rotY = num(msg.rotY);
    p.moving = !!msg.moving;
    // Moving cancels an emote: everyone watching sees it stop (their character cancels it too), and whoever arrives later must not find a stale one.
    if (p.moving && p.emote) delete p.emote;
    ctx.toNeighbors(c, { t: 'peer.move', id: c.id, x: p.x, y: p.y, z: p.z, rotY: p.rotY, moving: p.moving }, true);
  },
  act(ctx, c, msg) {
    if (msg.drink !== undefined) {
      // A drink from the rooftop bar, which stays up there.
      const drink = isDrink(msg.drink) && c.peer.floor === ROOF ? msg.drink : undefined;
      if (drink === c.peer.drink) return;
      if (drink) c.peer.drink = drink;
      else delete c.peer.drink;
      ctx.broadcast({ t: 'peer.act', id: c.id, drink: drink ?? null }, c.id, true);
      return;
    }
    if (typeof msg.smoke === 'boolean') {
      if (msg.smoke === !!c.peer.smoking) return;
      c.peer.smoking = msg.smoke;
      ctx.broadcast({ t: 'peer.act', id: c.id, smoke: msg.smoke }, c.id, true);
      return;
    }
    if (typeof msg.golf === 'boolean') {
      // The tee's on an office floor's balcony; there's none up on the roof.
      const golf = msg.golf && c.peer.floor !== ROOF;
      if (golf === !!c.peer.golfing) return;
      if (golf) c.peer.golfing = true;
      else delete c.peer.golfing;
      ctx.broadcast({ t: 'peer.act', id: c.id, golf }, c.id, true);
      return;
    }
    if (msg.throwing !== undefined) {
      // The dart board and the axe lane are up on the roof.
      const game = isBarGame(msg.throwing) && c.peer.floor === ROOF ? msg.throwing : undefined;
      if (game === c.peer.throwing) return;
      if (game) c.peer.throwing = game;
      else delete c.peer.throwing;
      ctx.broadcast({ t: 'peer.act', id: c.id, throwing: game ?? null }, c.id, true);
      return;
    }
    if (!throttle(c, 'act', 100)) return;
    ctx.toNeighbors(c, { t: 'peer.act', id: c.id }, true);
  },
  emote(ctx, c, msg) {
    if (!isEmote(msg.emote) || !c.emotes.take(Date.now())) return;
    const at = Date.now();
    // Kept on the peer so someone arriving mid-emote sees it too; one-shots expire, loops run until a move clears them.
    c.peer.emote = { id: msg.emote, at };
    const e = EMOTE_BY_ID.get(msg.emote)!;
    if (!e.loop) setTimeout(() => void (c.peer.emote?.at === at && delete c.peer.emote), e.seconds * 1000 + 1000);
    ctx.toNeighbors(c, { t: 'peer.emote', id: c.id, emote: msg.emote, at }, true);
  },
  punch(ctx, c, msg) {
    // A boop only lands on a peer standing on the same floor, within reach (twice the page's, as
    // positions on the wire lag a step behind). Nobody on the 2D view is standing anywhere.
    const target = ctx.clients.get(str(msg.to, 32));
    if (!target || target === c || target.out || c.peer.lite || target.peer.lite) return;
    if (target.peer.floor !== c.peer.floor) return;
    const dx = target.peer.x - c.peer.x;
    const dz = target.peer.z - c.peer.z;
    if (Math.hypot(dx, dz) > PUNCH_REACH * 2 || Math.abs(target.peer.y - c.peer.y) > 2) return;
    if (!c.punches.take(Date.now())) return;
    ctx.toNeighbors(c, { t: 'peer.punch', from: c.id, to: target.id }, true);
  },
  sit(ctx, c, msg) {
    // Everyone sees them sit down (or get up), and anyone who comes in later finds them sitting.
    // Only on a seat where they are: the roof's up on the roof, the office's on a floor.
    const key = str(msg.seat, 40);
    const seat = seatHereOn(ctx.maps.plan(), key, c.peer.floor === ROOF) ? key : undefined;
    if (seat === c.peer.seat) return;
    // Somebody on the floor got there first (two people arriving at an empty throne at once).
    // (Not yourself, on a connection that hasn't timed out yet after a reconnect.)
    const same = (o: typeof c) => o.peer.name === c.peer.name || (!!o.accountId && o.accountId === c.accountId);
    const there = seat && [...ctx.clients.values()].find((o) => o !== c && !same(o) && o.peer.seat === seat && o.peer.floor === c.peer.floor);
    if (there) {
      ctx.sendTo(c, { t: 'sit.refused', seat: key, by: there.peer.name });
      return;
    }
    if (seat) c.peer.seat = seat;
    else delete c.peer.seat;
    ctx.broadcast({ t: 'peer.update', peer: c.peer }, c.id);
  },
  carry(ctx, c, msg) {
    // Everyone on the floor sees the issue card in their hands, and whoever comes in later too.
    const issue = issueNumber(msg.issue);
    if (issue === c.peer.carrying?.issue) return;
    if (issue !== undefined) c.peer.carrying = { issue, title: str(msg.title, 200) };
    else delete c.peer.carrying;
    ctx.broadcast({ t: 'peer.update', peer: c.peer }, c.id);
  },
  profile(ctx, c, msg) {
    const name = str(msg.name, 24).trim();
    if (name && !c.accountId) c.peer.name = name;
    if (COLOR_RE.test(msg.color)) c.peer.color = msg.color;
    c.peer.look = sanitizeLook(msg.look, c.peer.look);
    ctx.broadcast({ t: 'peer.update', peer: c.peer });
  },
  voice(ctx, c, msg) {
    c.peer.voice = !!msg.voice;
    c.peer.muted = !!msg.muted;
    c.peer.sharing = !!msg.sharing;
    c.peer.video = !!msg.video;
    ctx.broadcast({ t: 'peer.update', peer: c.peer });
  },
  rtc(ctx, c, msg) {
    const target = ctx.clients.get(str(msg.to, 32));
    const floor = c.peer.floor;
    if (!target || target === c || target.out || c.peer.lite || target.peer.lite || target.peer.floor !== floor) return;
    if (floor && (!ctx.floorVisible(floor, c) || !ctx.floorVisible(floor, target))) return;
    ctx.sendTo(target, { t: 'rtc', from: c.id, data: msg.data });
  },
  chat(ctx, c, msg) {
    const who = c.peer.name;
    const text = str(msg.text, 500).trim();
    if (!text) return;
    const line: ChatLine = { from: c.id, name: who, color: c.peer.color, text, at: Date.now(), ...(c.accountId ? { account: true } : {}) };
    ctx.chat.add(line);
    ctx.broadcast({ t: 'chat', ...line });
  },
  doing(ctx, c, msg) {
    const what = str(msg.what, 60).trim() || undefined;
    const reading = msg.reading === true || undefined;
    if (what === c.peer.doing && reading === c.peer.reading) return;
    if (what) c.peer.doing = what;
    else delete c.peer.doing;
    if (reading) c.peer.reading = true;
    else delete c.peer.reading;
    ctx.broadcast({ t: 'peer.update', peer: c.peer });
  },
  ping(ctx, c, msg) {
    ctx.sendTo(c, { t: 'pong', at: num(msg.at), now: Date.now() });
  },
} satisfies HandlerMap<PresenceClientMsg>;
