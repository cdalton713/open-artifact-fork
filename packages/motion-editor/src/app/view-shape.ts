import { buildVideoViewContext, playSeconds, type VideoViewContext, type VideoViewMode } from '@openartifactsai/motion-core';

export interface ViewInputs {
  panel: string | null;
  time: number;
  playing: boolean;
  sceneKey: string | null;
  dirty: boolean;
  handEditRecords: readonly string[];
  versions?: { most: number; list: readonly string[]; version: string | null };
  ratios?: boolean;
  ratio?: string | null;
}

/** The mode a panel puts the page in: Export is `export`, any other panel `tweaks`, none `player`. */
export function viewMode(panel: string | null): VideoViewMode {
  if (panel === null) return 'player';
  return panel === 'export' ? 'export' : 'tweaks';
}

/** The context to publish; the playhead's place only while paused (it means little mid-play). */
export function videoViewContext(inputs: ViewInputs): VideoViewContext {
  return buildVideoViewContext({
    mode: viewMode(inputs.panel),
    dirty: inputs.dirty,
    selected: [],
    handEditRecords: inputs.handEditRecords,
    ...(inputs.playing ? {} : { at: playSeconds(inputs.time) }),
    ...(inputs.sceneKey !== null ? { scene: inputs.sceneKey } : {}),
    ...(inputs.versions !== undefined ? { versions: inputs.versions } : {}),
    ...(inputs.ratios === true ? { ratios: true, ratio: inputs.ratio ?? null } : {}),
  });
}
