/**
 * The video clips' own sound. The stage says, when it is ready, which clips sound and where on the play clock; their
 * files are decoded here and every sound input given to the player from then on carries the footage with it.
 */

import { loadFootage, type FilmSoundInput, type Footage } from '@openartifactsai/motion-audio';
import type { ReadyMessage } from './stage-controller.ts';
import type { SoundLoad } from './sound.ts';

/**
 * Where the clips' sound stands: `none` (no clip sounds), `coming` (being decoded), `ready` (decoded, or the clips
 * turned out to hold no sound), `lost` (a clip's file could not be read, so its sound is left out).
 */
export type FootageState = 'none' | 'coming' | 'ready' | 'lost';

/**
 * Wraps `give` so the inputs it passes on carry the clips' footage: the input given last is given again once the
 * footage is decoded, and each one after it carries it too. A film whose clips are silent passes inputs as they are.
 * `told` hears where the clips' sound stands, first at once.
 */
export function withClipSound(
  give: (input: FilmSoundInput) => void,
  ready: Pick<ReadyMessage, 'clips'>,
  load: SoundLoad,
  told: (state: FootageState) => void = () => undefined,
): (input: FilmSoundInput) => void {
  const uses = ready.clips ?? [];
  if (uses.length === 0) {
    told('none');
    return give;
  }
  told('coming');
  let last: FilmSoundInput | null = null;
  let footage: Footage | null = null;
  let unread = false;
  const bytesOf = async (name: string): Promise<ArrayBuffer | null> => {
    const asset = load.assets.find((each) => each.name === name);
    return asset === undefined ? null : load.bytes(asset.ref);
  };
  loadFootage(uses, bytesOf, { isCurrent: load.isCurrent, onUnread: () => void (unread = true) })
    .then((found) => {
      if (!load.isCurrent()) return;
      if (found !== null) {
        footage = found;
        if (last !== null) give({ ...last, footage });
      }
      told(unread ? 'lost' : 'ready');
    })
    .catch((error: unknown) => {
      console.warn('video: the clips\' sound could not be prepared', error);
      if (load.isCurrent()) told('lost');
    });
  return (input) => {
    last = input;
    give(footage === null ? input : { ...input, footage });
  };
}
