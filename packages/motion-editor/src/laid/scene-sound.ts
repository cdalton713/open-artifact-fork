import {
  MAX_LAID_MUTES,
  detachSoundBlocker,
  type ClipSoundUse,
  type DetachBlocker,
  type LaidItem,
  type LaidPart,
  type LaidRecord,
  type VideoFlags,
} from '@openartifactsai/motion-core';
import { clipSoundRow, type ClipSoundRowItem } from './model.ts';

/** The full timeline includes clip audio. An editor can also show just that track and its detached sounds. */
export const hasSoundRows = (flags: Pick<VideoFlags, 'timelineRows' | 'detachRows'>, editing: boolean): boolean =>
  flags.timelineRows || (editing && flags.detachRows);

export const soundOnTimeline = (item: LaidItem, full: boolean): boolean =>
  item.kind === 'sound' && (full || item.of !== undefined);

interface SceneAudio {
  /** One command mutes every eligible file in the scene, or unmutes every file without a separate track. */
  toggle: { mute: boolean; assets: string[] } | null;
  track: { restore: LaidItem } | { row: ClipSoundRowItem; blocker: DetachBlocker | null } | null;
}

/** A scene menu only handles the original clip audio. Overlaid videos and voice takes have their own controls. */
export function sceneAudio(
  record: LaidRecord,
  parts: readonly LaidPart[],
  index: number,
  clips: readonly ClipSoundUse[],
  separate: boolean,
  retimed = false,
): SceneAudio {
  const part = parts[index];
  const result: SceneAudio = { toggle: null, track: null };
  if (!part) return result;
  const scene = part.split?.of ?? part.key;
  const detached = record.items.filter((item) => item.kind === 'sound' && item.of === scene);
  const rows = clipSoundRow(clips, parts, record).filter(({ part: at, use, off }) =>
    at === index && !off && !use.take && use.level > 0,
  );
  const assets = new Set(rows.map((row) => row.source.asset));
  const runsOutside = ({ start, end }: ClipSoundRowItem) => start < part.start - 0.01 || end > part.start + part.dur + 0.01;
  const eligible = [...assets].filter((asset) => !rows.some((row) => row.source.asset === asset && runsOutside(row)));
  if (eligible.length && record.mutes.length + eligible.length <= MAX_LAID_MUTES) {
    result.toggle = { mute: true, assets: eligible };
  } else {
    const muted = record.mutes.filter((mute) => mute.scene === scene && !detached.some((item) => item.asset === mute.asset));
    if (muted.length) result.toggle = { mute: false, assets: muted.map((mute) => mute.asset) };
  }
  if (!separate) return result;
  const row = rows[0];
  if (row && rows.length === 1) {
    const blocker = retimed ? 'speed'
      : runsOutside(row) ? 'loop'
      : detachSoundBlocker(record, row.source, row.use);
    result.track = { row, blocker };
  } else if (!row && detached[0]) {
    result.track = { restore: detached[0] };
  }
  return result;
}
