/**
 * Camera video: Y (or the row in ⚙️ Settings) turns your webcam on, and everyone on your floor sees
 * your live video in a little framed card floating beside your character, fading in as they come
 * close and out as they walk away. While it's on, a small preview in the corner shows you what
 * you're sending (and a click on it turns it off). The video rides the voice connections (see
 * voice.ts); this is only the toggle and the drawing.
 */
import * as THREE from 'three';
import type { Ctx } from '../../core/context';
import { store } from '../../state';
import { $, h, toast } from '../../ui/dom';
import type { RemotePeer } from '../peers';
import './ui.css';

/** The card is fully there this close (m), and fades out linearly to nothing this far away. */
const NEAR = 3;
const FAR = 12;
/** How big the card is (m, 16:9), and where it floats: beside the head, clear of the name tag. */
const CARD_W = 0.96;
const CARD_H = 0.54;
const CARD_X = 0.95;
const CARD_Y = 1.75;

interface Card {
  group: THREE.Group;
  picture: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  frame: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  video: HTMLVideoElement;
  stream: MediaStream;
}

export interface CameraDeps {
  /** Everyone else on your floor, as you see them, by peer id (see features/peers). */
  remotes: Map<string, RemotePeer>;
}

/** Registers Y and the corner preview, and keeps a card on every peer whose camera is on. */
export function installCamera(ctx: Ctx, deps: CameraDeps) {
  const { voice, player } = ctx;
  const cards = new Map<string, Card>();

  async function toggleCamera() {
    if (voice.cameraOn) voice.stopCamera();
    else {
      const err = await voice.startCamera();
      if (err) toast(err, 'warn');
    }
  }
  ctx.keys.bind({ code: 'KeyY', run: () => void toggleCamera() });

  // Your own camera, bottom right, so you always know when you're broadcasting: a click turns it off.
  const own = h('video', { autoplay: true, playsinline: true, muted: true }) as HTMLVideoElement;
  const preview = h(
    'button.cam-preview.hidden',
    { type: 'button', title: 'Your camera is on: people near you see it (Y or a click here turns it off)' },
    own,
    h('span', {}, '📷 You'),
  );
  preview.addEventListener('click', () => void toggleCamera());
  $('hud').append(preview);

  function makeCard(stream: MediaStream): Card {
    const video = h('video', { autoplay: true, playsinline: true, muted: true }) as HTMLVideoElement;
    video.srcObject = stream;
    void video.play().catch(() => {});
    const texture = new THREE.VideoTexture(video);
    texture.colorSpace = THREE.SRGBColorSpace;
    const picture = new THREE.Mesh(
      new THREE.PlaneGeometry(CARD_W, CARD_H),
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, toneMapped: false }),
    );
    const frame = new THREE.Mesh(
      new THREE.PlaneGeometry(CARD_W + 0.09, CARD_H + 0.09),
      new THREE.MeshBasicMaterial({ color: '#fffaf3', transparent: true }),
    );
    frame.position.z = -0.006;
    const group = new THREE.Group();
    group.position.set(CARD_X, CARD_Y, 0);
    group.add(frame, picture);
    return { group, picture, frame, video, stream };
  }

  function drop(id: string) {
    const card = cards.get(id);
    if (!card) return;
    cards.delete(id);
    card.group.removeFromParent();
    card.picture.material.map?.dispose();
    card.picture.material.dispose();
    card.picture.geometry.dispose();
    card.frame.material.dispose();
    card.frame.geometry.dispose();
    card.video.srcObject = null;
  }

  /** Who shows a card: everyone on your floor whose camera the office says is on (see Voice.remoteCameras). */
  function refresh() {
    const streams = voice.remoteCameras();
    for (const [id, card] of cards) {
      const stream = streams.get(id);
      if (!stream || stream !== card.stream || !deps.remotes.has(id)) drop(id);
    }
    for (const [id, stream] of streams) {
      const r = deps.remotes.get(id);
      if (cards.has(id) || !r) continue;
      const card = makeCard(stream);
      r.person.root.add(card.group);
      cards.set(id, card);
    }
    const local = voice.localCamera;
    preview.classList.toggle('hidden', !local);
    if (own.srcObject !== local) own.srcObject = local;
  }
  voice.onChange(refresh);
  // Someone leaving, or going to another floor, takes their card with them.
  store.on('peers', refresh);

  const at = new THREE.Vector3();
  // After peers' own tick (they install first), so the cards hang where the characters ended up.
  ctx.ticks.add('others', () => {
    for (const [id, card] of cards) {
      const r = deps.remotes.get(id);
      if (!r) {
        drop(id);
        continue;
      }
      card.group.getWorldPosition(at);
      const d = Math.hypot(at.x - player.pos.x, at.z - player.pos.z);
      const k = Math.max(0, Math.min(1, (FAR - d) / (FAR - NEAR)));
      card.picture.material.opacity = k;
      card.frame.material.opacity = k;
      card.group.visible = k > 0.01;
      // The card turns to face you, whichever way its person is facing.
      card.group.rotation.y = Math.atan2(player.pos.x - at.x, player.pos.z - at.z) - r.person.root.rotation.y;
    }
  });

  return {
    /** Turns your camera on or off (Y does the same). */
    toggleCamera,
    /** Whether your camera is on. */
    on: () => voice.cameraOn,
  };
}
