/**
 * A video clip's own sound split off into a sound of its own, and put back. The stage says, each time it is ready,
 * which clips sound before anything laid over the film turns them off (`clip-sound`); the rows draw those, and a
 * detached one is muted in its scene while its sound plays from the sound row.
 */

import { create } from 'zustand';
import { toast } from '@openartifactsai/ui';
import {
  detachClipSound,
  detachSoundBlocker,
  laidSpan,
  restoreDetachedSound,
  type ClipSoundUse,
  type LaidItem,
} from '@openartifactsai/motion-core';
import { filmEngine } from '../engine/engine-context.ts';
import { changeLaid, laidBlock, laidNow, laidParts, selectLaid } from './state.ts';
import { detachedAndMoved, type ClipSoundRowItem } from './model.ts';
import * as words from './words.ts';

/** The clips' own sound, on the play clock, as the stage last said. */
export const useClipSound = create<{ own: readonly ClipSoundUse[] }>()(() => ({ own: [] }));

/** Listens for what the stage says of the clips' sound. */
export function watchClipSound(): () => void {
  const engine = filmEngine();
  if (engine === null) return () => {};
  return engine.onStageMessage((message) => {
    if (message.type === 'clip-sound') useClipSound.setState({ own: message.own });
  });
}

/** Splits the clip's sound off; says why when it cannot. Returns the new sound's id. */
export function detachSound(row: ClipSoundRowItem): string | null {
  const block = laidBlock();
  if (block !== null) {
    toast.add({ title: block });
    return null;
  }
  const blocker = detachSoundBlocker(laidNow(), row.source, { rate: row.use.rate, loop: row.use.loop });
  if (blocker !== null) {
    toast.add({ title: words.DETACH_BLOCKERS[blocker] });
    return null;
  }
  let id: string | null = null;
  const written = changeLaid(
    words.DETACH,
    (record) => {
      const next = detachClipSound(record, row.source);
      id = next.id;
      return next.record;
    },
    words.SOUND_DETACHED,
  );
  if (written === null || id === null) return null;
  selectLaid(id);
  toast.add({ title: words.SOUND_DETACHED });
  return id;
}

/** A clip's sound dragged `seconds` along: split off its clip and moved, as one step. Says why when it cannot. */
export function detachDragged(row: ClipSoundRowItem, seconds: number): string | null {
  const block = laidBlock();
  if (block !== null) {
    toast.add({ title: block });
    return null;
  }
  const blocker = detachSoundBlocker(laidNow(), row.source, { rate: row.use.rate, loop: row.use.loop });
  if (blocker !== null) {
    toast.add({ title: words.DETACH_BLOCKERS[blocker] });
    return null;
  }
  const parts = laidParts();
  const first = detachedAndMoved(laidNow(), row.source, parts, seconds);
  if (first === null) return null;
  const sound = first.record.items.find((item) => item.id === first.id);
  const span = sound === undefined ? null : laidSpan(sound, parts);
  let id: string | null = null;
  const written = changeLaid(
    words.DETACH,
    (record) => {
      const next = detachedAndMoved(record, row.source, parts, seconds);
      if (next === null) return record;
      id = next.id;
      return next.record;
    },
    span === null ? words.SOUND_DETACHED : words.soundDetachedAt(span.start),
  );
  if (written === null || id === null) return null;
  selectLaid(id);
  return id;
}

/** Whether `item` is a sound split off a clip, which can go back. */
export const canRestore = (item: LaidItem): boolean => item.kind === 'sound' && item.of !== undefined;

/** Puts a split-off sound back on its clip. */
export function restoreSound(id: string): void {
  const written = changeLaid(words.RESTORE_AUDIO, (record) => restoreDetachedSound(record, id, laidParts()), words.AUDIO_RESTORED);
  if (written === null) return;
  selectLaid(null);
  toast.add({ title: words.AUDIO_RESTORED });
}
