/**
 * What the strip does with versions and aspect ratios: show one, duplicate, rename and delete a version (with an
 * Undo), and ask the agent for more versions or ratios.
 */

import { announce, agentResultMessage, sendFailure } from '@openartifactsai/editor-kit';
import type { AgentSendResult } from '@openartifactsai/runtime';
import { toast } from '@openartifactsai/ui';
import {
  DIFFERENT_VERSION_START,
  MAIN_FILM_VIEW,
  MORE_VERSIONS_SAY,
  REQUEST_TOASTS,
  addRatiosRequest,
  addRatiosSay,
  addVersionWrites,
  deleteVersionWrites,
  newVersionId,
  readFilmVersions,
  renameVersionWrite,
  versionCreateBlock,
  versionDocuments,
  versionSource,
  versionWriteRefusal,
  moreVersionsRequest,
  type FilmShape,
  type FilmShapeId,
} from '@openartifactsai/motion-core';
import { sendAgentRequest, type RequestOutcome } from '../agent/send.ts';
import { REQUEST_SUBJECT } from '../agent/words.ts';
import { storedFilmDocuments, writeStoredFilmDocuments } from '../host/live-film.ts';
import { maybeSession } from '../host/session.ts';
import { TOO_MANY_FILES } from '../style/words.ts';
import { agentName, useWorking } from '../stores/working.ts';
import { showView } from './lens.ts';
import { useVersions, versionLabel } from './store.ts';
import * as words from './words.ts';

export const labelOf = (id: string | null): string => versionLabel(useVersions.getState().versions, id, words.ORIGINAL, words.versionNumber);

/** Why the agent can't be asked now, or `null`. */
export function askBlocked(): string | null {
  const { activity, asked } = useWorking.getState();
  if (activity === 'working') return words.ASK_WHEN_DONE;
  if (asked !== null) return words.ASK_WAITING;
  return null;
}

/** Why a version can't be added now, or `null`. */
export function addBlocked(): string | null {
  const { versions, most } = useVersions.getState();
  const block = versionCreateBlock(storedFilmDocuments(), versions, most);
  return block === 'most' ? words.AT_MOST : block === 'size' ? words.TOO_LARGE : null;
}

/** Copies version `id` (`null`: the first) into a new one after the others, and shows it. */
export function duplicateVersion(id: string | null): boolean {
  const stored = storedFilmDocuments();
  const versions = readFilmVersions(stored);
  const blocked = addBlocked();
  if (blocked !== null) {
    toast.add({ title: blocked });
    return false;
  }
  const source = versionSource(stored, versions, id);
  if (typeof source === 'string') {
    toast.add({
      title: source === 'making' ? words.STILL_MAKING : source === 'older' ? words.FIRST_OLDER : TOO_MANY_FILES(agentName()),
    });
    return false;
  }
  const created = newVersionId(versions);
  const writes = addVersionWrites(versions, created, words.copyOf(labelOf(id)), source);
  if (versionWriteRefusal(stored, writes) !== null) {
    toast.add({ title: words.TOO_LARGE });
    return false;
  }
  if (!writeStoredFilmDocuments(writes)) {
    toast.add({ title: words.NOT_SAVED });
    return false;
  }
  showView({ version: created, ratio: useVersions.getState().view.ratio });
  return true;
}

export function renameVersion(id: string, name: string): boolean {
  const write = renameVersionWrite(storedFilmDocuments(), id, name);
  if (write === null) return false;
  if (writeStoredFilmDocuments(new Map([write]))) return true;
  toast.add({ title: words.NOT_SAVED });
  return false;
}

/** Deletes version `id` whole; the toast's Undo writes it back as it was. */
export function deleteVersion(id: string): boolean {
  const stored = storedFilmDocuments();
  const versions = readFilmVersions(stored);
  const label = labelOf(id);
  const taken = versionDocuments(stored, id);
  const writes = deleteVersionWrites(stored, versions, id);
  if (useVersions.getState().view.version === id) showView({ ...useVersions.getState().view, version: null });
  if (!writeStoredFilmDocuments(writes)) {
    toast.add({ title: words.NOT_SAVED });
    return false;
  }
  const marked = writes.has('film/versions');
  const toastId = toast.add({
    title: words.deleted(label),
    actionProps: {
      children: words.UNDO,
      onClick: () => {
        toast.close(toastId);
        const back = new Map(taken);
        if (marked) back.set('film/versions', { v: 1 });
        if (!writeStoredFilmDocuments(back)) return void toast.add({ title: words.NOT_SAVED });
        announce(words.isBack(label));
      },
    },
  });
  return true;
}

/** Asks the agent for three more versions. */
export function askThreeVersions(): Promise<RequestOutcome> {
  return sendAgentRequest(moreVersionsRequest(), { say: MORE_VERSIONS_SAY });
}

/** Puts the start of a request for a different version in the person's message box, for them to finish. */
export async function askDifferentVersion(): Promise<void> {
  const agent = maybeSession()?.agent ?? null;
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(DIFFERENT_VERSION_START);
      toast.add({ title: REQUEST_TOASTS.copied });
    } catch {
      toast.add({
        title: REQUEST_TOASTS.failed,
        description: DIFFERENT_VERSION_START,
      });
    }
  };
  if (agent === null || maybeSession()?.canAsk !== true) return copy();
  let result: AgentSendResult;
  try {
    result = await agent.send({ title: words.NEW_VERSION, text: DIFFERENT_VERSION_START }, { deliver: 'stage' });
  } catch (error) {
    result = sendFailure(error);
  }
  if (result.status === 'failed') return copy();
  const { name, wakesIdle } = useWorking.getState();
  toast.add(agentResultMessage(result, REQUEST_SUBJECT, { name, wakesIdle }));
}

/** Asks the agent to lay the film out in more aspect ratios; the tiles wait for them. */
export async function askRatios(shapes: ReadonlyArray<FilmShape & { id: FilmShapeId }>): Promise<RequestOutcome> {
  if (shapes.length === 0) return 'failed';
  const outcome = await sendAgentRequest(addRatiosRequest(shapes), {
    say: addRatiosSay(shapes),
  });
  if (outcome === 'sent') {
    const waiting = useVersions.getState().waiting;
    useVersions.setState({
      waiting: [...waiting, ...shapes.map((shape) => shape.id).filter((id) => !waiting.includes(id))],
    });
  }
  return outcome;
}

export const showFirst = (): void => showView(MAIN_FILM_VIEW);
