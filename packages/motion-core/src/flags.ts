import { readRecordInput } from './json.ts';

/** Tools that need an explicit preference. Existing film data remains playable without these tools. */
const optional = [
  'versions', 'pages', 'ratios', 'shapeMenu',
  'layers', 'titles', 'shapes', 'sceneCopy', 'hideScenes', 'trimScenes', 'splitScenes', 'moveScenes', 'transitions',
  'timelineRows', 'timelineThumbs', 'musicRows', 'captionRows', 'enhancedEffects', 'workingCursor',
  'addClips', 'trimClips', 'clipCaptions', 'soundFiles', 'restoreLinks', 'musicCheck',
  'media', 'controls', 'script', 'recording', 'voiceCleanup', 'voicePolish', 'voiceover',
  'fontSlots', 'fetchFonts', 'colorRows',
  'storyboard', 'firstLooks', 'answerLooks', 'lookFlashes', 'undoAgent', 'smoothRestart', 'phoneEditing', 'presenceEffects',
  'movExport', 'sceneExport', 'sourceExport',
] as const;

const player = { midiExport: true, stageSameOrigin: true, backgroundExport: true, readAhead: true, waitForClips: true, detachRows: true };

export type VideoFlags = Record<keyof typeof player | typeof optional[number], boolean>;

export const DEFAULT_VIDEO_FLAGS = {
  ...player,
  ...Object.fromEntries(optional.map((key) => [key, false])),
} as VideoFlags;

const FLAG_NAMES = Object.keys(DEFAULT_VIDEO_FLAGS) as (keyof VideoFlags)[];

/** The defaults with every boolean `input` names in place of its own. */
export function readVideoFlags(input: unknown): VideoFlags {
  const record = readRecordInput(input);
  const flags = { ...DEFAULT_VIDEO_FLAGS };
  if (record === null) return flags;
  for (const name of FLAG_NAMES) {
    const value = record[name];
    if (typeof value === 'boolean') flags[name] = value;
  }
  const settings = readRecordInput(record.export);
  if (typeof settings?.background === 'boolean') flags.backgroundExport = settings.background;
  if (typeof settings?.waitForClips === 'boolean') flags.waitForClips = settings.waitForClips;
  if (typeof settings?.readAhead === 'boolean') flags.readAhead = settings.readAhead;
  const effects = readRecordInput(record.effects);
  if (effects?.redone === 'on' || effects?.redone === 'off') flags.enhancedEffects = effects.redone === 'on';
  const timeline = readRecordInput(record.timeline);
  if (timeline?.cards === 'thumbs' || timeline?.cards === 'names') flags.timelineThumbs = timeline.cards === 'thumbs';
  if (timeline?.detach === 'on' || timeline?.detach === 'off') flags.detachRows = timeline.detach === 'on';
  if (timeline?.rows === 'on' || timeline?.rows === 'off') flags.timelineRows = timeline.rows === 'on';
  const recording = readRecordInput(record.recording);
  if (typeof recording?.enabled === 'boolean') flags.recording = recording.enabled;
  if (recording?.clean === 'on' || recording?.clean === 'off') flags.voiceCleanup = recording.clean === 'on';
  if (recording?.polish === 'on' || recording?.polish === 'off') flags.voicePolish = recording.polish === 'on';
  return flags;
}
