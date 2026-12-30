import { namesFile } from '../media-names.ts';
import { LAID_MODULE, RECUT_MODULE, SCENES_MODULE, isJsonModuleName, sceneModuleName } from '../names.ts';
import { recordVersion } from '../records/common.ts';
import { MAX_LAID_ITEMS, parseLaidRecord, serializeLaidRecord, type LaidItem } from '../records/laid.ts';
import { goneSceneIds, parseRecutRecord } from '../records/recut.ts';
import type { RawScenes } from './film.ts';

/** Only the parts of a detached soundtrack which still travel with the deleted scene. */
export interface RemovedSceneSound {
  before: string;
  after: string | null;
  parts: LaidItem[];
}

type Modules = ReadonlyMap<string, string>;

/** A deleted video's other uses can include audio which was moved onto a different scene. */
export function mediaAfterRemoval(modules: Modules, raw: RawScenes, id: string, script: string) {
  const listed = raw.scenes.map((scene) => ({ id: String(scene.id), dur: Number(scene.dur) }));
  const hidden = goneSceneIds(parseRecutRecord(modules.get(RECUT_MODULE)), listed);
  const remains = listed.some((scene) => scene.id !== id && !hidden.has(scene.id));
  const before = modules.get(LAID_MODULE);
  const references = raw.scenes.filter((scene) => scene.id !== id).map((scene) => JSON.stringify(scene));
  const scripts = [script];
  let detached: RemovedSceneSound | undefined;
  if (before !== undefined && recordVersion(before, 'items') === 'ours') {
    const record = parseLaidRecord(before);
    const parts = record.items.filter((clip) => clip.of === id && clip.scene === id);
    const items = record.items.filter((clip) => !parts.includes(clip));
    if (parts.length) detached = { before, after: serializeLaidRecord({ ...record, items }), parts };
    // A mute survives for undo, but it cannot play a file on its own.
    const remaining = new Set(listed.map((scene) => scene.id));
    remaining.delete(id);
    const mutes = record.mutes.filter(({ scene }) => remaining.has(scene) || /^_\d+$/.test(scene));
    references.push(JSON.stringify({ ...record, items, mutes }));
  } else if (before !== undefined) {
    references.push(before);
  }
  for (const [name, code] of modules) {
    if (name === sceneModuleName(id) || name === SCENES_MODULE || name === LAID_MODULE) continue;
    if (isJsonModuleName(name)) references.push(code);
    else scripts.push(code);
  }
  const uses = (file: string): boolean => references.some((text) => text.includes(file)) || scripts.some((text) => namesFile(text, file));
  return { remains, detached, uses };
}

/** Merge into the current sound row when somebody has edited it since the scene was removed. */
export function restoredSceneSound(modules: Modules, sound?: RemovedSceneSound): string | undefined {
  if (!sound) return;
  const text = modules.get(LAID_MODULE);
  if ((text ?? null) === sound.after) return sound.before;
  if (text !== undefined && recordVersion(text, 'items') !== 'ours') return;
  const record = parseLaidRecord(text);
  const ids = new Set(record.items.map((item) => item.id));
  const parts = sound.parts.filter((item) => !ids.has(item.id)).slice(0, MAX_LAID_ITEMS - ids.size);
  if (!parts.length) return;
  return serializeLaidRecord({ ...record, items: record.items.concat(parts) }) ?? undefined;
}
