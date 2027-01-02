import type { ReactElement } from 'react';
import { AudioLines, Undo2, Volume2, VolumeX } from 'lucide-react';
import { MenuItem } from '@openartifactsai/ui';
import { withLaidMute, withoutLaidMute } from '@openartifactsai/motion-core';
import { videoFlags } from '../host/flags.ts';
import { MUTE, MUTED, UNMUTE, UNMUTED } from '../objects/words.ts';
import { useFilm } from '../stores/film.ts';
import { useWorking } from '../stores/working.ts';
import type { SceneMenuContext } from '../timeline/scene-menu.ts';
import { hasSoundRows, sceneAudio } from './scene-sound.ts';
import { audioAction, detachReason, detachSound, useClipSound } from './sound.ts';
import { changeLaid, laidBlock, useLaidParts, useLaidRecord } from './state.ts';
import { DETACH } from './words.ts';

/** The scene menu is registered only for editing. Muting stays available without a separate sound row. */
export function SceneAudioMenu({ span }: SceneMenuContext): ReactElement | null {
  const clips = useClipSound((s) => s.own);
  const parts = useLaidParts();
  const record = useLaidRecord();
  const retimed = useFilm((s) => s.clock?.parts[span.index]?.retimed);
  const working = useWorking((s) => s.activity === 'working');
  const part = parts[span.index];
  const scene = part?.split?.of ?? part?.key;
  if (scene === undefined) return null;
  const { toggle, track } = sceneAudio(record, parts, span.index, clips, hasSoundRows(videoFlags(), true), retimed);
  if (!toggle && !track) return null;
  const action = track && ('restore' in track ? audioAction(record, track.restore) : {
    label: DETACH,
    restore: false,
    disabled: track.blocker && detachReason(track.row, track.blocker),
    run: () => void detachSound(track.row),
  });
  const reason = laidBlock();
  const blocked = reason ?? action?.disabled;
  const changeMute = (): void => {
    if (!toggle) return;
    const apply = toggle.mute ? withLaidMute : withoutLaidMute;
    changeLaid(
      toggle.mute ? MUTE : UNMUTE,
      (now) => toggle.assets.reduce((next, asset) => apply(next, scene, asset), now),
      toggle.mute ? MUTED : UNMUTED,
      toggle.mute ? UNMUTED : MUTED,
    );
  };
  return (
    <>
      {toggle && (
        <MenuItem
          icon={toggle.mute ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
          data={{ 'data-scene-audio': toggle.mute ? 'mute' : 'unmute' }}
          disabled={working || !!reason}
          title={reason ?? undefined}
          onSelect={changeMute}
        >
          {toggle.mute ? MUTE : UNMUTE}
        </MenuItem>
      )}
      {action && (
        <MenuItem
          icon={action.restore ? <Undo2 className="size-4" /> : <AudioLines className="size-4" />}
          data={{ 'data-scene-audio': action.restore ? 'restore' : 'detach' }}
          disabled={working || !!blocked}
          title={blocked ?? undefined}
          onSelect={action.run}
        >
          {action.label}
        </MenuItem>
      )}
    </>
  );
}
