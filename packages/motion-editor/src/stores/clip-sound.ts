import { create } from 'zustand';
import type { ClipSoundUse } from '@openartifactsai/motion-core';

interface ClipAudio {
  original: readonly ClipSoundUse[];
  silent: ReadonlySet<string>;
  /** The clip tracks available to edit, before any mutes set on the timeline. */
  own: readonly ClipSoundUse[];
}

export const useClipSound = create<ClipAudio>()(() => ({ original: [], silent: new Set(), own: [] }));

/** The stage and the audio decoder can report in either order. */
export function updateClipSound(patch: Partial<Pick<ClipAudio, 'original' | 'silent'>>): void {
  useClipSound.setState((prev) => {
    const original = patch.original ?? prev.original;
    const silent = patch.silent ?? prev.silent;
    return { original, silent, own: silent.size ? original.filter((clip) => !silent.has(clip.name)) : original };
  });
}
