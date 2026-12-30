/** Recording with the same speech source as the original uploads. */
import { create } from 'zustand';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { announce } from '@openartifactsai/editor-kit';
import { sameFilmView, type Film, type FilmView } from '@openartifactsai/motion-core';
import { toast } from '@openartifactsai/ui';
import { holdEdit } from '../engine/field-edits.ts';
import { pushUndo, type UndoDeclined } from '../engine/undo.ts';
import { filmSource, storedFilmDocuments, writeFilmDocuments, type FilmDocuments } from '../host/live-film.ts';
import { recordingSettings } from '../host/recording-settings.ts';
import { maybeSession } from '../host/session.ts';
import { assetUpload, clipRemake, mediaLookup } from '../media/sources.ts';
import { selectDuration, useFilm } from '../stores/film.ts';
import { editingShown, useWorking } from '../stores/working.ts';
import { useVersions } from '../versions/store.ts';
import { checkedLine } from './narration-code.ts';
import { batchChanges, chooseBatch, rejectedWords, replayIfCurrent, sameReading, type Batch, type Reading, type VoiceDraft } from './retake-request.ts';
import { matchingRetakes, planRetakes, protectSharedTakes, retakesStillMatch, type RecordedChange, type RetakeEdit } from './retake-write.ts';
import { recordVoiceChanges } from './record.ts';
import { useVoiceover } from './store.ts';
import * as words from './words.ts';

type Readings = ReadonlyMap<string, Reading>;
interface Recording {
  keys: ReadonlySet<string>;
  aliases: ReadonlyMap<string, string>;
  refused: ReadonlySet<string> | 'all';
}
export const useRerecording = create<Recording>()(() => ({ keys: new Set(), aliases: new Map(), refused: new Set() }));

const readyToEdit = (): boolean => {
  const work = useWorking.getState();
  return editingShown(work) && work.canAsk && work.activity !== 'working';
};

function waitAtMost<T>(pending: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => resolve(null), ms);
    void pending.then(resolve, reject).finally(() => clearTimeout(timeout));
  });
}

async function readingsFor(docs: FilmDocuments, names: readonly string[]): Promise<Readings> {
  const takes = new Map<string, Reading>();
  if (!maybeSession()?.media || !names.length) return takes;
  await Promise.all(names.map(async (name) => {
    const { provenance, route } = await clipRemake(assetUpload(docs, name));
    if (route !== 'source' || provenance?.kind !== 'speech') return;
    const { voice, instructions, language } = provenance.request;
    takes.set(name, { voice, instructions, language });
  }));
  return takes;
}

interface Offers {
  film: Film;
  names: string;
  takes: Readings;
}

/** Read the provenance of edited takes only. Keep the same offer while typing in those fields. */
function useReadings(film: Film | null, edits: readonly VoiceDraft[]): Readings | null {
  const names = edits.map(({ change }) => change.audio).join('\n');
  const [known, setKnown] = useState<Offers | null>(null);
  useEffect(() => {
    if (!film || !names) return;
    let active = true;
    const takes = names.split('\n').filter((name) => checkedLine(film, name) !== null);
    void waitAtMost(readingsFor(filmSource.documents(), takes), 3000).then((found) => {
      if (active) setKnown({ names, film, takes: found ?? new Map() });
    });
    return () => {
      active = false;
    };
  }, [film, names]);
  return known?.film === film && known.names === names ? known.takes : null;
}

/** During a reload keep the new audio until the player reports this film's timeline. */
function waitForTimeline(): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      stopLoading();
      stopListening();
      stopWorking();
      clearTimeout(timer);
      resolve();
    };
    const check = (): void => {
      const { stage } = useFilm.getState();
      const { fresh, lines } = useVoiceover.getState();
      if (stage === 'error' || stage === 'idle' || !lines || (stage === 'ready' && fresh && useWorking.getState().activity !== 'working')) finish();
    };
    const stopLoading = useFilm.subscribe(check);
    const stopListening = useVoiceover.subscribe(check);
    const stopWorking = useWorking.subscribe(check);
    const timer = setTimeout(finish, 30_000);
    check();
  });
}

function rememberRecording(edit: RetakeEdit, view: FilmView, entries: readonly VoiceDraft[]): void {
  const aliases = new Map(useRerecording.getState().aliases);
  for (const [next, prior] of edit.replacements) {
    const key = entries.find(({ change }) => change.audio === prior)?.key;
    if (key) aliases.set(next, aliases.get(prior) ?? key);
  }
  useRerecording.setState({ aliases });
  const restore = (undo: boolean): UndoDeclined | void => {
    if (!readyToEdit()) {
      const agent = useWorking.getState().name;
      return { said: undo ? words.moveUndoOff(agent) : words.moveRedoOff(agent), keep: true };
    }
    if (!sameFilmView(view, useVersions.getState().view) || !retakesStillMatch(filmSource.documents(), undo ? edit.after : edit.before)) {
      return { said: words.RECORDING_STALE, keep: false };
    }
    const side = undo ? 'before' : 'after';
    const changes = protectSharedTakes(storedFilmDocuments(), view.version, edit[side]);
    if (!writeFilmDocuments(changes)) return { said: words.RECORDING_UNSAVED, keep: true };
    edit[side] = changes;
    mediaLookup().forget();
  };
  pushUndo({
    label: words.MOVE_UNDO_LABEL,
    undid: words.RECORDING_UNDONE,
    redid: words.RECORDING_REDONE,
    undo: () => restore(true),
    redo: () => restore(false),
  });
  announce(edit.extended ? words.RECORDED_LONGER : words.RECORDED);
}

const notify = (title: string): void => void toast.add({ title });

function failure(reason: string, retry: () => void): void {
  switch (reason) {
    case 'cancelled': return;
    case 'day_limit': return notify(words.RECORDING_LIMIT);
    case 'down': return notify(words.RECORDING_UNAVAILABLE);
    case 'no_source':
    case 'unsupported':
    case 'unavailable':
    case 'refused': return retry();
    default: return notify(words.RECORDING_FAILED);
  }
}

async function recordBatch(batch: Batch, replay: () => boolean): Promise<void> {
  const { entries, reading } = batch;
  const media = maybeSession()?.media;
  if (!media || !readyToEdit() || useRerecording.getState().keys.size) return;
  const documents = filmSource.documents();
  const view = useVersions.getState().view;
  const voice = useFilm.getState().meta?.narrators?.voice;
  const lines = entries.filter(({ change }) => change.words).map(({ change }) => ({ text: change.words }));
  const keys = new Set(entries.map(({ key }) => key));
  useRerecording.setState({ keys });
  announce(words.RECORDING);
  const release = holdEdit();
  let saved = false;
  const fallback = (reason: string, line?: number): void => {
    useRerecording.setState({ refused: rejectedWords(entries, reason, line) });
    if (saved || !navigator.userActivation?.isActive || !replay()) notify(words.RECORDING_NEEDS_AGENT);
  };
  try {
    const latest = await waitAtMost(readingsFor(documents, entries.map(({ change }) => change.audio)), 3000);
    if (entries.some(({ change }) => {
      const source = latest?.get(change.audio);
      return !source || !sameReading(source, reading);
    })) return fallback('unavailable');
    const made = !lines.length ? { clips: [], failed: [] } : await waitAtMost(media.speech({ ...reading, lines }), 105_000);
    if (!made) return notify(words.RECORDING_FAILED);
    const { code: reason, n: declined } = made.failed?.[0] ?? {};
    if (reason && !made.clips.length) return failure(reason, () => fallback(reason, declined));
    const edits: RecordedChange[] = batchChanges(entries, made.clips);
    if (!edits.length) return notify(words.RECORDING_FAILED);
    await waitForTimeline();
    const state = useFilm.getState();
    const heard = useVoiceover.getState();
    if (state.stage !== 'ready' || !readyToEdit() || !heard.fresh || !heard.lines) return notify(words.RECORDING_UNSAVED);
    if (voice !== state.meta?.narrators?.voice || !sameFilmView(view, useVersions.getState().view)) return notify(words.RECORDING_STALE);
    const now = filmSource.documents();
    const timeline = { lines: heard.lines, parts: state.clock?.parts ?? [], scenes: state.scenes?.scenes ?? null, end: selectDuration(state) };
    const matching = matchingRetakes(documents, now, timeline, edits);
    if (matching.length !== edits.length) notify(words.RECORDING_STALE);
    if (!matching.length) return;
    const edit = planRetakes(now, timeline, matching);
    if (!edit) return fallback('blocked');
    edit.after = protectSharedTakes(storedFilmDocuments(), view.version, edit.after);
    if (!writeFilmDocuments(edit.after)) return notify(words.RECORDING_UNSAVED);
    saved = true;
    rememberRecording(edit, view, entries);
    for (const { key, change } of entries) if (edit.applied.has(change.audio)) heard.type(key, undefined);
    mediaLookup().forget();
    if (reason) failure(reason, () => fallback(reason, declined));
  } catch (error) {
    const reason = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'failed';
    failure(reason, () => fallback(reason));
  } finally {
    release();
    useRerecording.setState({ keys: new Set() });
  }
}

/** The line button can use its original source even when recording a whole page is not enabled. */
export function useRecording(drafts: readonly VoiceDraft[], lineCount: number) {
  const here = useRef(false);
  useLayoutEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  const [page] = useState(() => recordingSettings().page);
  const film = useFilm((s) => s.film);
  const voice = useFilm((s) => s.meta?.narrators?.voice);
  const takes = useReadings(film, drafts);
  const { keys, aliases, refused } = useRerecording();
  const sizes = { lines: lineCount, assets: film?.assets.length ?? 0 };
  const batch = page && voice && takes ? chooseBatch(drafts, takes, refused, sizes) : null;
  const record = (only?: string): void => {
    const state = useVoiceover.getState();
    if (state.asked || !state.fresh || !readyToEdit() || useRerecording.getState().keys.size) return;
    const selected = only && takes ? chooseBatch(drafts.filter((draft) => draft.key === only), takes, refused, sizes) : batch;
    if (!selected) return void recordVoiceChanges(only);
    const view = useVersions.getState().view;
    const retry = replayIfCurrent(
      () => {
        const current = useVoiceover.getState();
        return here.current && current.typed === state.typed && current.fresh && readyToEdit()
          && sameFilmView(view, useVersions.getState().view) && voice === useFilm.getState().meta?.narrators?.voice;
      },
      () => void recordVoiceChanges(only),
    );
    void recordBatch(selected, retry);
  };
  return { keys, aliases, count: batch?.entries.length, record, checking: !!drafts.length && takes === null, page };
}
