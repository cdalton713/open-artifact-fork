import type { DocumentValue } from '@openartifactsai/live-store';
import {
  ASSETS_COLLECTION, MAX_ASSETS, MAX_MODULES, RECUT_MODULE, VOICE_SETTINGS, assetDocumentPath, decodeFilm, isModuleDocument, moduleDocumentPath,
  parseFilmAsset, parseRecutRecord, playSeconds, recordVersion, routeVersionWrites, serializeRecutRecord, setRecutScene, type ClockPart, type SceneEntry,
} from '@openartifactsai/motion-core';
import type { FilmDocuments } from '../host/live-film.ts';
import { recutParts } from '../recut/lapsed.ts';
import { checkedLine, recordedLines, type LineRecording } from './narration-code.ts';
import { lengthsForVoice } from './retake-timing.ts';
import { voiceWords } from './lines.ts';

export interface RetakeTimeline {
  lines: readonly { audio: string; text: string; dur: number; at: number }[];
  parts: readonly ClockPart[];
  scenes: readonly SceneEntry[] | null;
  end: number;
}

export interface RecordedChange {
  audio: string;
  was: string;
  words: string;
  clip: { ref: string; mime: string; dur: number } | null;
}

type Patches = Map<string, DocumentValue | null>;

export interface RetakeEdit {
  before: Patches;
  after: Patches;
  /** New file name to the take it replaced. */
  replacements: Map<string, string>;
  applied: Set<string>;
  extended: boolean;
}

const cutPath = moduleDocumentPath(RECUT_MODULE);

/** A delayed response can still apply to the lines that remain unchanged. */
export function matchingRetakes(original: FilmDocuments, current: FilmDocuments, timeline: RetakeTimeline, changes: readonly RecordedChange[]): RecordedChange[] {
  const earlier = decodeFilm(original);
  const now = decodeFilm(current);
  const spoken = new Map(timeline.lines.map((line) => [line.audio, voiceWords(line.text)]));
  return changes.filter(({ audio, was }) => {
    const token = checkedLine(earlier, audio);
    const path = assetDocumentPath(audio);
    return token !== null && token === checkedLine(now, audio) && spoken.get(audio) === was && current.get(path)?.ref === original.get(path)?.ref;
  });
}

function extendScenes(timeline: RetakeTimeline, record: DocumentValue | undefined, durations: Map<string, number | null>): DocumentValue | false | null {
  const stretches = lengthsForVoice(timeline.parts, timeline.lines, timeline.end, durations);
  if (!stretches) return false;
  if (!stretches.size) return null;
  if (record && (!isModuleDocument(record) || recordVersion(record.text, 'scenes') !== 'ours')) return false;
  const parts = recutParts(timeline.parts, timeline.scenes);
  let cut = parseRecutRecord(record?.text);
  for (const [index, length] of stretches) {
    cut = setRecutScene(cut, parts, index, { kind: 'dur', dur: playSeconds(length) });
  }
  const text = serializeRecutRecord(cut);
  return text && text !== record?.text ? { ...record, kind: 'json', text } : false;
}

/** Plan one store write. A rejected timing or a name collision leaves the original recording intact. */
export function planRetakes(documents: FilmDocuments, timeline: RetakeTimeline, changes: readonly RecordedChange[]): RetakeEdit | null {
  const film = decodeFilm(documents);
  const after: Patches = new Map();
  const audioFields = new Map<string, LineRecording | null>();
  const durations = new Map<string, number | null>();
  const replacements = new Map<string, string>();
  if (film.cut || !changes.length || film.assets.length > MAX_ASSETS) return null;
  for (const { audio, words, clip } of changes) {
    const path = assetDocumentPath(audio);
    if (!documents.has(path) || audioFields.has(audio)) return null;
    after.set(path, null);
    if (!clip) {
      if (words !== '') return null;
      audioFields.set(audio, null);
      durations.set(audio, null);
      continue;
    }
    const name = 'vo-' + clip.ref.slice(-8);
    const media = parseFilmAsset(name, clip);
    const output = assetDocumentPath(name);
    const seconds = Number(clip.dur.toFixed(2));
    if (!media?.mime.startsWith('audio/') || !media.ref.startsWith('_blob/') || !(seconds > 0 && seconds <= VOICE_SETTINGS.maxLineSeconds)) return null;
    if (documents.has(output) || after.has(output)) return null;
    after.set(output, { mime: media.mime, ref: clip.ref, dur: seconds });
    audioFields.set(audio, { audio: name, text: words, dur: seconds });
    durations.set(audio, seconds);
    replacements.set(name, audio);
  }
  if (changes.filter(({ clip }) => !clip).length >= timeline.lines.length) return null;
  const narration = recordedLines(film, audioFields);
  if (!narration) return null;
  after.set(narration.path, { ...documents.get(narration.path), ...narration.data });
  const recut = extendScenes(timeline, documents.get(cutPath), durations);
  if (recut === false) return null;
  if (recut) {
    if (!documents.has(cutPath) && film.storedModules.length >= MAX_MODULES) return null;
    after.set(cutPath, recut);
  }
  const before: Patches = new Map();
  for (const path of after.keys()) before.set(path, documents.get(path) ?? null);
  return { before, after, replacements, applied: new Set(audioFields.keys()), extended: !!recut };
}

/**
 * Voice takes live in a shared collection. A second version or a sound layer can still play a take after
 * its line changes. Retain such assets in both directions of the edit, including a later undo.
 */
export function protectSharedTakes(stored: FilmDocuments, version: string | null, changes: Patches): Patches {
  const prefix = ASSETS_COLLECTION + '/';
  const removing = new Map<string, string[]>();
  for (const [path, value] of changes) {
    if (value !== null || !path.startsWith(prefix)) continue;
    const name = path.slice(prefix.length);
    removing.set(path, [JSON.stringify(name), "'" + name + "'", '`' + name + '`']);
  }
  if (!removing.size) return changes;
  const routed = version ? routeVersionWrites(version, changes) : changes;
  const result = new Map(changes);
  for (const [key, existing] of stored) {
    if (!removing.size) break;
    if (key.startsWith(prefix)) continue;
    const data = routed.has(key) ? routed.get(key) : existing;
    const source = data?.text ?? data?.code;
    if (typeof source !== 'string') continue;
    for (const [path, references] of removing) {
      if (!references.some((name) => source.includes(name))) continue;
      const original = stored.get(path);
      if (original) result.set(path, original);
      removing.delete(path);
    }
  }
  return result;
}

export function retakesStillMatch(documents: FilmDocuments, expected: ReadonlyMap<string, DocumentValue | null>): boolean {
  for (const [path, value] of expected) {
    const present = documents.get(path) ?? null;
    if (present === value || JSON.stringify(present) === JSON.stringify(value)) continue;
    if (path !== cutPath || !isModuleDocument(present) || !isModuleDocument(value)) return false;
    const entries = (text: string) => parseRecutRecord(text).scenes.map((entry) => JSON.stringify(entry)).sort().join('\n');
    if (entries(present.text) !== entries(value.text)) return false;
  }
  return true;
}
