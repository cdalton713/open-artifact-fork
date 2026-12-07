import type { FilmShapeId } from '@openartifactsai/motion-core';
import { joinWithAnd } from '@openartifactsai/motion-core';

export const ORIGINAL = 'Original';
export const versionNumber = (n: number): string => `Version ${n}`;
export const versionAtRatio = (version: string, ratio: string): string => `${version}, ${ratio}`;
export const versionMaking = (version: string): string => `${version}, the agent is making it.`;
export const VERSIONS = 'Versions';
export const optionsFor = (version: string): string => `Options for ${version}`;
export const VERSION = 'Version';
export const RENAME = 'Rename';
export const DUPLICATE = 'Duplicate';
export const DELETE = 'Delete';
export const deleted = (version: string): string => `${version} deleted`;
export const isBack = (version: string): string => `${version} is back`;
export const UNDO = 'Undo';
export const copyOf = (version: string): string => `Copy of ${version}`;
export const ASK_THREE = 'Ask the agent for three versions';
export const ASK_DIFFERENT = 'Ask the agent for a different version…';
export const RENAME_VERSION = 'Rename version';
export const NAME = 'Name';
export const SAVE = 'Save';
export const CANCEL = 'Cancel';

export const ASPECT_RATIOS = 'Aspect ratios';
export const NEW_VERSION = 'New version';
export const ADD_RATIO = 'Add an aspect ratio';
export const ON_ITS_WAY = 'On its way';
export const ALREADY_ASKED = 'Already asked';
export const ratioWaiting = (shape: string): string => `${shape}, the agent is laying it out.`;
export const ONE_AT_A_TIME = 'One at a time';
export const SIDE_BY_SIDE = 'Side by side';
export const LAYOUT = 'Layout';
export const ASK_WHEN_DONE = 'You can ask once the agent has finished.';
export const ASK_WAITING = 'Your last request is waiting for the agent.';

export function askRatiosLabel(count: number): string {
  if (count === 2) return 'Ask the agent for both';
  if (count === 3) return 'Ask the agent for all three';
  if (count === 1) return 'Ask the agent for it';
  return 'Ask the agent for all four';
}

const SHAPE_LABELS: Readonly<Record<FilmShapeId, string>> = {
  wide: 'Wide, 16:9',
  vertical: 'Tall, 9:16',
  square: 'Square, 1:1',
  portrait: 'Portrait, 4:5',
};
const SHAPE_NAMES: Readonly<Record<FilmShapeId, string>> = {
  wide: 'Wide',
  vertical: 'Tall',
  square: 'Square',
  portrait: 'Portrait',
};

/** `Tall, 9:16`; a size that is none of the named shapes goes by its ratio. */
export const shapeLabel = (id: FilmShapeId | null, ratio: string): string => (id === null ? ratio : SHAPE_LABELS[id]);
export const shapeName = (id: FilmShapeId | null, ratio: string): string => (id === null ? ratio : SHAPE_NAMES[id]);

export const showing = (shape: string): string => `Showing ${shape}`;
export const ready = (shapes: readonly string[]): string => `${joinWithAnd(shapes)} ${shapes.length === 1 ? 'is' : 'are'} ready`;

export const AT_MOST = 'This animation has as many versions as it can hold. Delete one to add another.';
export const TOO_LARGE = 'This animation is too large to hold another version. Delete one to make room.';
export const STILL_MAKING = 'The agent is still making this version. Duplicate it once its scenes are in.';
export const FIRST_OLDER = 'This animation was made in an older way, so its first version can’t be copied. Ask the agent for a new version instead.';
export const OPEN_DELETED = 'The version you had open was deleted, so the first version is showing.';
export const NOT_SAVED = 'Couldn’t save, so nothing changed. Try again.';
export const CODE_ERROR = 'The animation’s code has an error';
export const EXPORTING = 'Exporting. Playback returns when it’s done.';
export const EXPORT = 'Export';

export const zoomFit = (pct: number): string => `${pct}%, fit all`;
export const zoomPct = (pct: number): string => `${pct}%`;
export const ZOOM = 'Zoom';
export const ZOOM_IN = 'Zoom in';
export const ZOOM_OUT = 'Zoom out';
