/**
 * Words typed over a line of the film, written to `retyped.json`; the stage loads the film with them in place. Each
 * change can be undone line by line.
 */

import { announce } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import {
  RETYPED_MODULE,
  filmTextSources,
  type Film,
  TWEAKS_SETTINGS,
  normalizeRetypedText,
  parseCopyLineWordId,
  parseRetypedRecord,
  retypeLine,
  serializeRetypedRecord,
  withRetypedLine,
  type RetypedRecord,
} from '@openartifactsai/motion-core';
import { currentRecord, sayCopyWords } from '../layers/retouch.ts';
import { dropUndo, heldEntry, pushUndo, type UndoEntry } from '../engine/undo.ts';
import { useCameUp } from '../engine/came-up.ts';
import { editingShown, useWorking } from '../stores/working.ts';
import { useFilm } from '../stores/film.ts';
import { readRecord, recordText, refusesLaterRecord, writeRecord } from '../tweaks/record-documents.ts';
import { copiesToKeep, filmScan, sameLines } from './text-model.ts';
import { useText } from './text-store.ts';
import * as words from './words.ts';

interface TextTrial {
  film: Film;
  revision: number;
  before: RetypedRecord;
  proposed: RetypedRecord;
  undo: UndoEntry;
}

let trial: TextTrial | undefined;

function sameTextSources(first: Film, second: Film): boolean {
  const a = filmTextSources(first);
  const b = filmTextSources(second);
  return a.length === b.length && a.every(({ name, text }, i) => name === b[i]?.name && text === b[i]?.text);
}

/** Undo a failed edit only if the words and their source still belong to this attempt. */
export function watchTextLoads(): () => void {
  function finish(loaded: number, failed: boolean, showOriginal: boolean): void {
    const { film, revision, records } = useFilm.getState();
    if (!film || loaded !== revision) return;
    const attempt = trial;
    if (attempt && loaded <= attempt.revision) return;
    if (attempt && !sameLines(attempt.proposed.lines, records.retyped?.lines ?? [])) {
      if (recordText(RETYPED_MODULE) === serializeRetypedRecord(attempt.proposed)) return;
    }
    trial = undefined;
    if (!failed || !editingShown(useWorking.getState())) return;
    if (
      attempt && heldEntry(attempt.undo) &&
      sameTextSources(attempt.film, film) &&
      sameLines(attempt.proposed.lines, records.retyped?.lines ?? []) &&
      recordText(RETYPED_MODULE) === serializeRetypedRecord(attempt.proposed) &&
      writeLines(attempt.before)
    ) {
      dropUndo(attempt.undo);
      toast.add({ title: words.TEXT_ROLLED_BACK });
    } else if (showOriginal) {
      toast.add({ title: words.ORIGINAL_TEXT_SHOWN });
    }
  }
  const stopReady = useCameUp.subscribe((result, previous) => {
    finish(result.revision, result.original, result.original && !previous.original);
  });
  const stopError = useFilm.subscribe((state, before) => {
    if (trial && state.stage === 'error' && state.stageProblem !== before.stageProblem && state.stageProblem?.phase === 'load') {
      finish(state.revision, true, false);
    }
  });
  return () => {
    stopError();
    stopReady();
    trial = undefined;
  };
}

function writeLines(record: RetypedRecord): boolean {
  if (!writeRecord(RETYPED_MODULE, serializeRetypedRecord(record))) return false;
  useText.setState({ typed: record.lines });
  return true;
}

/** Sets one line as given (undo and redo): the words were checked when first typed. */
function putLine(was: string, v: string): void {
  if (refusesLaterRecord(RETYPED_MODULE, 'lines')) return;
  const record = readRecord(RETYPED_MODULE, parseRetypedRecord);
  if ((record.lines.find((line) => line.was === was)?.v ?? '') === v) return;
  writeLines(withRetypedLine(record, was, v));
}

/** The person typed `typed` over the line the code spells `was` (`''`: its own words again). */
export function retypeWords(was: string, typed: string): boolean {
  const film = useFilm.getState().film;
  if (film === null || refusesLaterRecord(RETYPED_MODULE, 'lines')) return false;
  const record = readRecord(RETYPED_MODULE, parseRetypedRecord);
  const outcome = retypeLine(record, was, typed, { scan: filmScan(film), cut: film.cut });
  switch (outcome.kind) {
    case 'same':
      return true;
    case 'gone':
      toast.add({ title: words.LINE_GONE });
      return false;
    case 'full':
      toast.add({ title: words.TOO_MUCH_TEXT });
      return false;
    case 'changed': {
      const before = record.lines.find((line) => line.was === was)?.v ?? '';
      const after = outcome.v;
      const { revision } = useFilm.getState();
      const shown = useCameUp.getState();
      if (after !== '' && shown.original && shown.revision === revision) {
        toast.add({ title: words.FIX_EARLIER_TEXT });
        return false;
      }
      if (!writeLines(outcome.record)) return false;
      const entry = { label: words.TEXT_CHANGE, undo: () => putLine(was, before), redo: () => putLine(was, after) };
      pushUndo(entry);
      trial = after === '' ? undefined : { film, revision, before: record, proposed: outcome.record, undo: entry };
      announce(after === '' ? words.TEXT_RESET : words.TEXT_CHANGED);
      return true;
    }
    default: {
      const never: never = outcome;
      return never;
    }
  }
}

/**
 * Sets the words of a line in the list: a duplicate's line keeps them as its own; a line of the film is retyped, and
 * the duplicates on the picture that say it, with no words of their own yet, keep saying what they say now.
 */
export function setWords(id: string, typed: string): boolean {
  const copy = parseCopyLineWordId(id);
  if (copy !== null) return sayCopyWords([{ ...copy, text: normalizeRetypedText(typed) }]);
  const state = useText.getState();
  const film = useFilm.getState();
  const keep = copiesToKeep(
    {
      nodes: state.nodes,
      sites: filmScan(film.film)?.sites ?? [],
      shown: state.shown,
      typed: state.typed ?? film.records.retyped?.lines ?? [],
      elsewhere: TWEAKS_SETTINGS.elsewhere && film.scenes !== null,
      retouched: currentRecord(),
    },
    id,
  );
  if (keep.length > 0) sayCopyWords(keep, true);
  return retypeWords(id, typed);
}
