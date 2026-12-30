import { MAX_LAID_SECONDS, MIN_LAID_SECONDS, type LaidItem, isLaidTake } from './laid.ts';
import { semitoneRate } from './sound-edits.ts';

const suffix = '.sound.mp4';
export const soundStem = (name: string): string | null => /^([a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?)\.sound\.mp4$/.exec(name)?.[1] ?? null;

export function soundFilename(label: string, used: ReadonlySet<string>): string {
  const normalized = label
    .replace(/\.[^./]+$/, '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{Mark}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const root = normalized || 'sound';
  for (let attempt = 1; ; attempt++) {
    const index = attempt === 1 ? '' : '-' + String(attempt);
    const name = root.slice(0, 30 - index.length).replace(/-+$/, '') + index + suffix;
    if (!used.has(name)) return name;
  }
}

/** Keep the source interval fixed when changing the pitch of a file at the playhead. */
export function pitchFile(item: LaidItem, step: number): LaidItem {
  if (item.kind !== 'sound' || item.of !== undefined || isLaidTake(item) || !Number.isFinite(step)) return item;
  const pitch = Math.min(12, Math.max(-12, Math.round(step)));
  const seconds = (item.dur * semitoneRate(item.pitch)) / semitoneRate(pitch);
  const copy = { ...item, dur: Math.min(MAX_LAID_SECONDS, Math.max(MIN_LAID_SECONDS, seconds)) };
  if (pitch === 0) delete copy.pitch;
  else copy.pitch = pitch;
  return copy;
}

/** Keep an effect in Media if a script names it or computes a key at runtime. */
export function scoreUsesSound(source: string, asset: string): boolean {
  const stem = soundStem(asset);
  if (!stem) return false;
  const constructsName = /\b(?:ticks|fx)\s*\(/.test(source);
  for (const match of source.matchAll(/(['"`])@([\w-]*)(\1|\$\{)/g)) {
    const [, quote, name = '', end] = match;
    if (end === quote && name.toLowerCase() === stem) return true;
    if (!constructsName) continue;
    if (end !== quote && quote === '`') return true;
    if (end === quote && (!name || name.endsWith('-') || /^[\s)]*\+/.test(source.slice(match.index + match[0].length)))) return true;
  }
  return false;
}

export const MAX_FILE_CUES = 400;
export const MAX_SOUND_LENGTH = 180;

export function recordedEffectName(patch: string): string | null {
  if (!patch.startsWith('@')) return null;
  const file = patch.substring(1).toLowerCase() + suffix;
  return soundStem(file) === null ? null : file;
}

export function soundFileIssue(name: string, duration: unknown): string | undefined {
  if (!name.endsWith(suffix)) return;
  if (!soundStem(name)) return 'S.fx expects 1\u201330 lowercase letters, digits or interior dashes before .sound.mp4. Rename this sound so it can play.';
  if (typeof duration !== 'number') return 'Include dur in seconds so the player knows the length of this effect.';
  if (duration > 300) return 'The player reads dur as 300 seconds at most. Check the unit and use a sound no longer than three minutes.';
}

/** Changing a trimmed cue must leave at least a second of its recording beyond the cut. */
export function cueFitsFile(offset: number, seconds: number | undefined, pitch: number): boolean {
  const trim = Math.min(MAX_SOUND_LENGTH * 2, Math.max(0, offset));
  return !trim || (seconds ?? 0) / semitoneRate(pitch) >= 1 + trim;
}

export function cuePitchLimit(offset: number, seconds: number | undefined, selected: number): number {
  if (selected >= 12) return selected;
  for (let step = selected + 1; step <= 12; step++) {
    if (!cueFitsFile(offset, seconds, step)) return step - 1;
  }
  return 12;
}
