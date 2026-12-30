import {
  BAND_EFFECTS,
  bandInstrument,
  FX_NAMES,
  MAX_FILE_CUES,
  MAX_SOUND_LENGTH,
  recordedEffectName,
  assignEffects,
  parseSoundCue,
  playSeconds,
  soundCueId,
  semitoneRate,
  type ClipSoundUse,
  type LaidBand,
  type LaidRecord,
  type ScoreData,
  type ScoreEvent,
  type SoundCue,
  type SoundEdit,
} from '@openartifactsai/motion-core';
import type { PlayedScore, PlayedScoreEvent } from '../protocol.ts';
import { hash } from './fx/numbers.ts';
import { playedScore, type NaturalPart, type SceneClock } from './recut.ts';

const gesture = /^(?:stop|filter)$/i;

/** Identify an effect before stretching or rearranging the film. Pick-ups on a beat just
 * before a scene starts belong to the scene that wrote them. */
export function scoreCues(score: ScoreData, parts: readonly NaturalPart[]): ScoreData {
  const events = score.events.map((event) => {
    if (event.kind !== 'fx' || (event.track && gesture.test(event.patch))) return event;
    const start = event.sceneAt ?? event.t;
    const at = start > event.t && start - event.t < 3 ? start : event.t;
    const i = Math.max(
      0,
      parts.findLastIndex((p) => p.a0 <= at + 0.000001),
    );
    const part = parts[i];
    const cue = parseSoundCue({
      scene: part?.key ?? '_' + i,
      sound: event.patch.toLowerCase(),
      t: Math.round((event.t - (part?.a0 ?? 0)) * 100) / 100,
      ...(event.midi ? { note: event.midi } : {}),
    });
    return cue ? { ...event, cue } : event;
  });
  return { ...score, events };
}

// Resolve the clip before cutting. The original cue identifies the edit even if its first frame disappears.
function sourceEffect(event: ScoreEvent, edit: SoundEdit | undefined, lengths: ReadonlyMap<string, number>): ScoreEvent {
  if (event.kind !== 'fx') return event;
  const patch = edit?.as ?? event.patch;
  const source = { ...event, patch };
  if (edit?.as) {
    if (BAND_EFFECTS.some((name) => name === patch) && !FX_NAMES.some((name) => name === patch)) source.track = 'fx';
    else delete source.track;
    if (edit.sound.startsWith('@') && !patch.startsWith('@')) source.vel *= 64 / 127;
  }
  const file = recordedEffectName(patch);
  const length = file && !source.track ? lengths.get(file) : undefined;
  if (length && length > 0) {
    const atPitch = Math.max(0.25, length / semitoneRate(edit?.pitch));
    source.dur = Math.min(atPitch, source.params?.fileLength ?? Infinity);
  }
  return source;
}

function adjust(event: PlayedScoreEvent, changes: Map<string, SoundEdit>, end: number): PlayedScoreEvent {
  const edit = event.cue ? changes.get(soundCueId(event.cue)) : undefined;
  if (!edit) return event;
  const { scene, t, sound, note } = edit;
  const cue: SoundCue = { scene, t, sound, ...(note !== undefined ? { note } : {}) };
  const start = playSeconds(Math.max(0, Math.min(end, event.t + (edit.by ?? 0))));
  const next: PlayedScoreEvent = { ...event, t: start, cue };
  if (edit.level !== undefined) next.level = edit.level;
  if (edit.pitch !== undefined) next.shift = edit.pitch;
  if (edit.off) next.off = true;
  if (start !== event.t) next.by = start - event.t;
  return next;
}

function clipEvent(event: PlayedScoreEvent, band: LaidBand): PlayedScoreEvent | null {
  const offset = band.at ?? 0;
  const from = Math.max(-offset, band.from ?? 0);
  const to = band.to ?? Infinity;
  const hit = event.t;
  if (event.kind === 'fx' && !event.track && /^(?:swell|rise|revswell)$/i.test(event.patch)) {
    if ((band.from && hit - event.dur < band.from - 1e-6) || hit + offset < -1e-6 || hit > to + 1e-6) return null;
    return { ...event, t: playSeconds(Math.max(0, hit + offset)) };
  }
  const start = Math.max(hit, from);
  const dur = Math.min(hit + event.dur, to) - start;
  if (dur <= 1e-6) return null;
  const delta = start - hit;
  const file = event.kind === 'fx' && !event.track && event.patch.startsWith('@');
  if (!file && delta > 1e-6 && !gesture.test(event.patch) && (event.kind === 'drum' || dur < 0.05 || (event.kind === 'fx' && event.dur < 1))) return null;
  return {
    ...event,
    t: playSeconds(start + offset),
    ...(file ? { params: { ...event.params, fileOffset: (event.params?.fileOffset ?? 0) + delta, fileLength: dur } } : {}),
    dur,
    ...(event.cue && delta > 0 ? { by: (event.by ?? 0) + delta } : {}),
    ...(event.cue && dur < event.dur - 1e-6 ? { whole: event.dur } : {}),
  };
}

/** Keep the filter setting already reached at a trim. The first retained point of a
 * clipped ramp no longer has the original start at which to set its value. */
function filterSection(events: PlayedScoreEvent[], band: LaidBand): PlayedScoreEvent[] {
  const points: { when: number; gain: number }[] = [];
  const value = (t: number): number => {
    const i = points.findLastIndex((p) => p.when <= t);
    if (i < 0) return 127;
    const a = points[i]!,
      b = points[i + 1];
    return b ? a.gain + ((b.gain - a.gain) * (t - a.when)) / (b.when - a.when) : a.gain;
  };
  for (const e of events.slice(0, 200)) {
    const gain = value(e.t);
    while (points.length && points.at(-1)!.when >= e.t) points.pop();
    points.push({ when: e.t, gain }, { when: e.t + Math.max(0.02, e.dur), gain: Math.max(0, Math.min(127, e.vel)) });
  }
  const at = band.at ?? 0;
  const start = Math.max(-at, band.from ?? 0);
  const end = band.to ?? Infinity;
  if (end <= start) return [];
  const out: PlayedScoreEvent[] = [];
  const add = (x: number, y: number, vel: number): void => {
    out.push({ ...events[0]!, t: playSeconds(x + at), dur: Math.max(0.02, y - x), vel });
  };
  let previous = start;
  const first = value(start);
  if (first !== 127) add(start, start + 0.02, first);
  for (const p of points)
    if (p.when > start && p.when < end) {
      add(previous, p.when, p.gain);
      previous = p.when;
    }
  if (isFinite(end) && previous < end) add(previous, end, value(end));
  return out;
}

export function shapeScore(
  score: ScoreData,
  record: LaidRecord | null,
  clock: SceneClock,
  fileDurations: ReadonlyMap<string, number> = new Map(),
): PlayedScore {
  if (record === null && !score.events.some((e) => e.patch.startsWith('@'))) return playedScore(score, clock);
  const changes = assignEffects(
    score.events.flatMap((e) => (e.cue ? [e.cue] : [])),
    record?.fx ?? [],
  );
  const sources = score.events.map((e) => sourceEffect(e, e.cue && changes.get(soundCueId(e.cue)), fileDurations));
  const heard = playedScore({ ...score, events: sources }, clock);
  const placed = heard.events.map((e) => adjust(e, changes, clock.duration)).sort((a, b) => a.t - b.t);
  const events: PlayedScoreEvent[] = [];
  const sweeps = new Map<string, { events: PlayedScoreEvent[]; band: LaidBand }>();
  for (const e of placed) {
    const band = e.kind === 'fx' ? record?.effects : record?.music;
    if (!band || (!band.from && !band.to && !band.at)) {
      events.push(e);
      continue;
    }
    if (e.track && e.patch.toLowerCase() === 'filter') {
      const set = sweeps.get(e.track) ?? { events: [], band };
      set.events.push(e);
      sweeps.set(e.track, set);
      continue;
    }
    const kept = clipEvent(e, band);
    if (kept) events.push(kept);
  }
  for (const sweep of sweeps.values()) events.push(...filterSection(sweep.events, sweep.band));
  return { ...heard, events: events.sort((a, b) => a.t - b.t) };
}

/** File sounds use the same decoder as uploaded clips. Generated sounds use the synth. */
export function scoreFiles(
  score: PlayedScore | null,
  assets: ReadonlySet<string>,
  duration: number,
  warn?: (message: string) => void,
): ClipSoundUse[] {
  if (!score) return [];
  const missing = new Set<string>();
  const uses: ClipSoundUse[] = [];
  const gain = score.mix?.effects ?? 1;
  for (const e of score.events) {
    if (e.kind !== 'fx' || !e.patch.startsWith('@')) continue;
    const name = recordedEffectName(e.patch);
    if (e.track || !name || !assets.has(name)) {
      if (missing.size < 20) missing.add(e.patch.slice(0, 32));
      continue;
    }
    if (e.off || uses.length === MAX_FILE_CUES) continue;
    const level = fileLevel(e, gain);
    const start = Math.max(0, e.t);
    const dur = Math.min(duration - start, e.dur - (start - e.t));
    if (level <= 0 || dur < 0.02) continue;
    const pitch = e.shift ?? 0;
    const rate = semitoneRate(pitch);
    const offset = Math.min(2 * MAX_SOUND_LENGTH, Math.max(0, e.params?.fileOffset ?? 0));
    uses.push({ name, fromScore: true, level, pitch, rate, loop: false, at: playSeconds(start), second: (offset + (start - e.t)) * rate, dur });
  }
  if (uses.length === MAX_FILE_CUES) warn?.(`Up to ${MAX_FILE_CUES} file effects can play. Later cues are silent.`);
  if (missing.size) warn?.(`The score cannot play ${[...missing].join(', ')}. Add <slug>.sound.mp4 and play it with S.fx('@<slug>', t) outside a scene track.`);
  return uses;
}

function fileLevel(event: PlayedScoreEvent, gain: number): number {
  const level = event.level ?? 1;
  const volume = level >= 0 && level <= 1 ? level : 1;
  const replaced = event.cue && !event.cue.sound.startsWith('@');
  return Math.min(1, gain * volume * (replaced ? 1 : event.vel / 127));
}

/** Keep alternating sounds tied to the order they were written in even after a move. */
export function mixEffects(score: PlayedScore): PlayedScore {
  const takes = new Map<PlayedScoreEvent, number>();
  const counts = new Map<string, number>();
  let strongBeat = false;
  const onset = (e: PlayedScoreEvent): number => e.t - (e.by ?? 0);
  for (const e of score.events.filter((v) => v.track).sort((a, b) => onset(a) - onset(b))) {
    if (e.track === 'drums' && ['punch', 'smack'].includes(bandInstrument('drums', e.patch)?.name ?? '')) strongBeat = true;
    if (e.track !== 'fx') continue;
    const key = e.cue?.sound ?? e.patch;
    const number = counts.get(key) ?? 0;
    takes.set(e, number);
    counts.set(key, number + 1);
  }
  const events = score.events.map((e): PlayedScoreEvent => {
    const patch = e.track && bandInstrument(e.track, e.patch);
    if (patch?.sort !== 'effect') return e;
    let accent = false;
    switch (patch.name) {
      case 'impact':
        accent = strongBeat;
        break;
      case 'thump':
        accent = e.vel < 42;
        break;
      case 'bird':
      case 'thunder':
        accent = (takes.get(e) ?? 0) % 2 === Math.round(hash(e.params?.deal ?? 0));
        break;
    }
    return { ...e, effectMix: accent ? 'accent' : 'studio' };
  });
  return { ...score, events };
}
