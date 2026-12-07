import type { LaidItem, LaidShape } from '@openartifactsai/motion-core';

/** Seconds as people read them: up to two decimals, no trailing zeros. */
export const secs = (value: number): string => `${Math.round(value * 100) / 100} s`;
const pct = (value: number): number => Math.round(value * 100);

export const ADD_SHAPE = 'Add shape';
export const ADD_PHOTO = 'Photo…';
export const ADD_VIDEO_OVER = 'Video over the picture…';
export const SHAPE_NAMES: Record<LaidShape, string> = { rect: 'Rectangle', oval: 'Ellipse', line: 'Line', arrow: 'Arrow' };
export const NO_SCENES = 'You can add shapes once the animation has scenes on the timeline.';
export const whileWorking = (agent: string): string => `You can change the animation once ${agent} has finished.`;
export const WHILE_COMMENTING = 'You can change the animation once you leave comment mode.';
export const NO_ROOM = 'No room for more. Delete a shape, video, or photo first.';
export const NOT_A_PICTURE = 'That file is not a picture this page can show.';
export const NOT_A_VIDEO = 'That file is not a video this page can play (MP4 or WebM, at most 20 MB).';
export const COULDNT_STORE = 'The file could not be stored. Try again.';
export const added = (name: string): string => `${name} added`;
export const undoWhileWorking = (agent: string): string => `Undo is off while ${agent} is working.`;
export const redoWhileWorking = (agent: string): string => `Redo is off while ${agent} is working.`;

export const KIND_NAMES: Record<LaidItem['kind'], string> = { video: 'Video', photo: 'Photo', sound: 'Sound', shape: 'Shape' };
export const deleted = (item: LaidItem): string => `${item.kind === 'shape' ? 'Shape' : KIND_NAMES[item.kind]} deleted`;

export const ADD_LAID = 'Add';
export const CHANGE_LAID = 'Change';
export const MOVE_LAID = 'Move';
export const RESIZE_LAID = 'Resize';
export const DELETE_LAID = 'Delete';
export const RETIME_LAID = 'Retime';
export const DETACH = 'Detach from video';
export const RESTORE_AUDIO = 'Restore audio';
export const SOUND_DETACHED = 'Sound detached';
export const soundDetachedAt = (time: number): string => `Sound detached, starts at ${secs(time)}`;
export const AUDIO_RESTORED = 'Audio restored';
export const OUT_OF_STEP = 'Its scene now plays at another speed, so this sound is out of step with the picture.';

export const onPicture = (name: string): string => `${name} on the picture`;
export const MOVE_ON_PICTURE = 'Move';
export const HANDLES = {
  nw: 'Resize from the top left corner',
  ne: 'Resize from the top right corner',
  sw: 'Resize from the bottom left corner',
  se: 'Resize from the bottom right corner',
} as const;
export const MOVE_START = 'Move the start';
export const MOVE_END = 'Move the end';
export const movedTo = (x: number, y: number): string => `Moved to ${pct(x)}% from the left, ${pct(y)}% from the top`;
export const resizedTo = (w: number, h: number): string => `Resized to ${pct(w)}% wide, ${pct(h)}% high`;

export const FRONT_ROW = 'Videos and photos in front of titles';
export const BACK_ROW = 'Videos and photos behind titles';
export const SOUND_ROW = 'Sounds';
export const CLIP_SOUND_ROW = 'Video sound';
export const span = (name: string, from: number, to: number): string => `${name}, ${secs(from)} to ${secs(to)}`;
export const NOT_PLAYING = 'not playing';
export const spanNotPlaying = (name: string, from: number, to: number): string => `${span(name, from, to)}, ${NOT_PLAYING}`;
export const lostScene = (name: string): string => `${name} lost its scene`;
export const PLACE_AT_PLAYHEAD = 'Place at playhead';
export const REMOVE = 'Remove';
export const PLACED_AT_PLAYHEAD = 'Placed at playhead';
export const REMOVED = 'Removed';
export const TRIM_LAID = 'Trim';
export const ORDER_LAID = 'Order';
export const ROW_KEYS = 'ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Alt+ArrowLeft Alt+ArrowRight Alt+Shift+ArrowLeft Alt+Shift+ArrowRight ArrowUp ArrowDown Delete';
export const startsAt = (time: number): string => `Starts at ${secs(time)}`;
export const lasts = (time: number): string => `Lasts ${secs(time)}`;

export const CLOSE = 'Close';
export const EDIT_IN_PANEL = 'Edit in panel';
export const EDIT_ON_PICTURE = 'Edit on picture';
export const BACK = 'Back';
export const NAME = 'Name';
export const RENAME = 'Rename';
export const renamedTo = (name: string): string => `Renamed to ${name}`;
export const rowOf = (n: number, total: number): string => `Row ${n} of ${total}`;
export const TIMING = 'Timing';
export const START = 'Start';
export const LENGTH = 'Length';
export const FROM = 'From';
export const FROM_HINT = 'Where in the file it starts';
export const VOLUME = 'Volume';
export const FRAME = 'Frame';
export const LEFT = 'Left';
export const TOP = 'Top';
export const WIDTH = 'Width';
export const HEIGHT = 'Height';
export const SIZING = 'Sizing';
export const FILL = 'Fill';
export const FIT = 'Fit';
export const BRING_TO_FRONT = 'Bring to front';
export const SEND_TO_BACK = 'Send to back';
export const IN_FRONT_HINT = 'In front of titles and other videos';
export const BEHIND_HINT = 'Behind titles and other videos';
export const IN_FRONT = 'In front';
export const AT_THE_BACK = 'At the back';
export const ENDS = 'Ends';
export const LINE_ENDS = { start: { x: 'Start X', y: 'Start Y' }, end: { x: 'End X', y: 'End Y' } } as const;
export const APPEARANCE = 'Appearance';
export const COLOR = 'Color';
export const STYLE = 'Style';
export const FILLED = 'Filled';
export const OUTLINED = 'Outlined';
export const THICKNESS = 'Thickness';
export const CORNERS = 'Corners';
export const OPACITY = 'Opacity';
export const INK_NAMES = { ground: 'Background', main: 'Main', second: 'Second', accent: 'Accent' } as const;
export const select = (name: string): string => `Select ${name}`;
export const deleteNamed = (name: string): string => `Delete ${name}`;

export const soundOf = (scene: string): string => `Sound of ${scene}`;
export const soundSays = (name: string, from: number, to: number, detached: boolean): string =>
  `${name}${detached ? ', detached from its video' : ''}, ${secs(from)} to ${secs(to)}`;
export const clipSoundSays = (scene: string, from: number, to: number, off: boolean): string =>
  off ? `Sound of ${scene}, off` : `Sound of ${scene}, ${secs(from)} to ${secs(to)}`;
export const DETACH_BLOCKERS = {
  speed: 'Set this scene to 1× to detach its sound.',
  loop: 'A looping clip’s sound cannot be detached.',
  room: 'No room for more. Delete a sound, video, or photo first.',
  detached: 'This sound is detached already.',
} as const;
