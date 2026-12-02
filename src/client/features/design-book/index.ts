import type { FloorDesign } from '../../../shared/protocol/design-book';
import type { Ctx } from '../../core/context';
import { aside, hintTitle, key, onE } from '../../core/hint';
import { clip } from '../../ui/dom';
import { openDesignBook } from './ui';

declare module '../../world/types' {
  interface InteractKinds {
    designbook: true;
  }
}

export function installDesignBook(ctx: Ctx) {
  const view = ctx.office.designBook;
  let design: FloorDesign | undefined;
  function sync(msg: { designBook?: FloorDesign }) {
    design = msg.designBook;
    view.set(design);
  }
  ctx.messages.on('welcome', sync);
  ctx.messages.on('floor.enter', sync);
  ctx.interactions.define('designbook', {
    reach: 2.6,
    hint: () => {
      const count = design?.screens.length ?? 0;
      const name = design ? clip(design.brand.name || design.name, 24) : '';
      return { k: `designbook-${name}-${count}`, parts: [hintTitle('📘 Design'), aside(`${name} · ${count} approved screen${count === 1 ? '' : 's'}`), key('E', 'Open')] };
    },
    use: onE(() => { if (design) openDesignBook(design); }),
  });
}
