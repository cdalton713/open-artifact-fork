/**
 * What somebody who may edit an artifact, but does not own it, can send from their computer: the files their page on the
 * site could write, and in `comments.json` what the page lets them do there. A computer is not the page, so each request
 * is held to it here ({@link LinkEditor}, `ArtifactFiles.write`).
 *
 * The page's own rules are these:
 *
 * - Files: a built-in type's page writes `project/` (`pagePathProblem` in the type server's `store.ts`), its documents
 *   (`db/`, for the types that keep them) and uploads (`_blobs/`, named by what they hold: one is added or deleted, never
 *   changed); a doc or a workbook is its type server's to write. A page artifact, or one of a type published to the site,
 *   writes what the frame core takes (`reservedPath` and `typePath` in the server SDK's `files.ts`) and the documents its
 *   `db` rules let an editor write.
 * - Comments: `CommentStore` and its callers (`db-host.ts`, `core.ts`). Only its author edits a message. Reactions are
 *   each person's own. An editor resolves, opens again, moves and deletes any thread, and deletes any message.
 *
 * Pure: the caller reads the files as they are when the changes go in.
 */

import { isAnnotationMessageId, readStoredAnnotation, serverWrittenPath } from '@openartifactsai/protocol';
import type { LinkEditor } from '../core/link/services.ts';

export const COMMENTS_FILE = 'comments.json';
export const COMMENT_PICTURES = '_comments/';
export const UPLOADS = '_blobs/';
export const DOCUMENTS = 'db/';

/** What a built-in type keeps its contents in, besides `project/` (a test compares it with the type server's own table). */
export const BUILT_IN_STORES: Readonly<Record<string, 'files' | 'db' | 'doc' | 'workbook'>> = {
  slides: 'files',
  design: 'files',
  'design-system': 'files',
  whiteboard: 'db',
  data: 'db',
  motion: 'db',
  docs: 'doc',
  sheets: 'workbook',
};
export const isBuiltIn = (type: string): boolean => Object.hasOwn(BUILT_IN_STORES, type);
/** The free page: its `index.html` is the artifact's, not its type's. */
const PAGE_TYPE = 'page';

const PATH_MAX = 512;
const NOT_THEIRS = 'is not a file an editor of this artifact can change';

/** A segment of a document's path (`splitPath` in the server SDK's `db.ts`). */
const DOCUMENT_STEP = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;

/** The document a path of `db/` holds, as its segments; null when it holds none. */
export function documentOf(path: string): string[] | null {
  if (!path.startsWith(DOCUMENTS) || !path.endsWith('.json')) return null;
  const steps = path.slice(DOCUMENTS.length, -'.json'.length).split('/');
  return steps.length % 2 === 0 && steps.length <= 16 && steps.every((step) => DOCUMENT_STEP.test(step) && step !== '.' && step !== '..') ? steps : null;
}

/** Why an editor's page could not write a path, or null when it could. The rules of `db/` in a page are the caller's to ask. */
export function editorPathRefusal(path: string, type: string): string | null {
  if (path === COMMENTS_FILE || path.startsWith(COMMENT_PICTURES)) return null;
  if (path.length > PATH_MAX) return `is longer than ${PATH_MAX} characters`;
  const steps = path.split('/');
  if (path.startsWith(UPLOADS)) return steps.length === 2 && !steps[1]!.startsWith('.') ? null : NOT_THEIRS;
  if (path.startsWith(DOCUMENTS)) return (!isBuiltIn(type) || BUILT_IN_STORES[type] === 'db') && documentOf(path) ? null : NOT_THEIRS;
  if (isBuiltIn(type)) {
    if (serverWrittenPath(path)) return null;
    return steps[0] === 'project' && steps.length > 1 && !steps.some((step) => step.startsWith('.')) ? null : NOT_THEIRS;
  }
  // As a file system that ignores case, or how a letter is written, takes it.
  const folded = path.normalize('NFKC').toLowerCase();
  const [first = '', ...rest] = folded.split('/');
  const reserved = folded.split('/').some((step) => step.startsWith('.')) || first.startsWith('_') || ['db', 'history', 'node_modules', 'doc', 'sheet'].includes(first) || folded === COMMENTS_FILE || folded.endsWith('.lock');
  const ofType = folded === 'skill.md' || (type !== PAGE_TYPE && ((first === 'index.html' && !rest.length) || first === 'artifact-type'));
  return reserved || ofType ? NOT_THEIRS : null;
}

// ---- comments --------------------------------------------------------------------------------------------------------

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** Limits of `CommentStore` in the server SDK. */
const TEXT_MAX = 10_000;
const TO_MAX = 33;
const NAME_MAX = 200;
const LABEL_MAX = 200;
const DETAIL_MAX = 2000;
const EMOJI_MAX = 32;
const NUMBER_MAX = 999_999_999;
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

/** Whether two JSON values are the same, whatever the order of their keys. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => same(item, b[i]));
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  return keys.length === Object.keys(b).filter((key) => b[key] !== undefined).length && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
}

const isTime = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
const isName = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= NAME_MAX;
const optional = (value: unknown, holds: (value: unknown) => boolean): boolean => value === undefined || holds(value);
const isAgent = (author: unknown): boolean => isRecord(author) && author.kind === 'agent';

/** Whether an author is this person, as the site names the authors of its comments (a page artifact's have the user id too). */
function isPerson(author: unknown, { id, name }: LinkEditor): boolean {
  return isRecord(author) && author.kind === 'user' && author.name === name && (author.principal === undefined || author.principal === id);
}

/** An author this person may put to something new: themself, or an agent of theirs. */
const mayWriteAs = (author: unknown, editor: LinkEditor): boolean =>
  isRecord(author) && Object.keys(author).every((key) => ['kind', 'name', 'principal'].includes(key)) && (isPerson(author, editor) || (isAgent(author) && isName(author.name) && author.principal === undefined));

/** Two records' keys that differ, but for `free` ones. */
const changedKeys = (before: Json, after: Json, free: readonly string[]): string[] =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => !free.includes(key) && !same(before[key], after[key]));

class Refusal extends Error {}
const refuse: (why: string) => never = (why) => {
  throw new Refusal(why);
};

const reactionKey = (reaction: unknown): string => (isRecord(reaction) ? JSON.stringify([reaction.emoji, isRecord(reaction.author) ? [reaction.author.kind, reaction.author.name, reaction.author.principal] : null]) : '');

/** Only the person's own reactions came or went. */
function checkReactions(before: unknown, after: unknown, editor: LinkEditor, where: string): void {
  if (!optional(after, Array.isArray)) refuse(`${where} has reactions that are no list.`);
  const [was, now] = [before, after].map((list) => new Map(listOf(list).map((reaction) => [reactionKey(reaction), reaction])));
  if (now!.size !== listOf(after).length) refuse(`${where} has a reaction twice.`);
  for (const [key, reaction] of was!) if (!same(now!.get(key), reaction) && !(isRecord(reaction) && isPerson(reaction.author, editor))) refuse(`${where} has somebody else's reaction changed.`);
  for (const [key, reaction] of now!) {
    if (same(was!.get(key), reaction)) continue;
    if (!isRecord(reaction) || !mayWriteAs(reaction.author, editor)) return refuse(`${where} has a reaction by somebody else.`);
    if (typeof reaction.emoji !== 'string' || !reaction.emoji.trim() || reaction.emoji.length > EMOJI_MAX || !isTime(reaction.at)) refuse(`${where} has a reaction that is none.`);
  }
}

/** The words of a message and whom they ask. */
function checkWords(message: Json, where: string): void {
  const { text, to, annotation } = message;
  if (typeof text !== 'string' || text.length > TEXT_MAX) return refuse(`${where} has no text, or more than ${TEXT_MAX} characters.`);
  const drawn = text.trim() ? undefined : readStoredAnnotation(annotation);
  if (!text.trim() && !drawn?.marks.length && !drawn?.picture) refuse(`${where} has no text.`);
  if (!optional(to, (names) => Array.isArray(names) && names.length <= TO_MAX && names.every(isName))) refuse(`${where} asks people that are no list of names.`);
}

function checkNewMessage(message: Json, editor: LinkEditor, where: string): void {
  if (!mayWriteAs(message.author, editor)) refuse(`${where} is new and has another author than ${editor.name} or an agent.`);
  if (!ID.test(String(message.id))) refuse(`${where} has an id a message cannot have.`);
  checkWords(message, where);
  if (!isTime(message.at) || !optional(message.editedAt, isTime)) refuse(`${where} has no time.`);
  if (message.annotation !== undefined && !readStoredAnnotation(message.annotation)) refuse(`${where} has a drawing that cannot be read.`);
  if (!optional(message.assignee, (name) => (name === null || isName(name)) && !isAgent(message.author))) refuse(`${where} assigns nobody that can be.`);
  if (!optional(message.joined, (joined) => typeof joined === 'boolean') || !optional(message.submission, (key) => typeof key === 'string' && key.length <= NAME_MAX)) refuse(`${where} has marks a message cannot have.`);
  checkReactions(undefined, message.reactions, editor, where);
}

function checkKnownMessage(before: Json, after: Json, editor: LinkEditor, where: string): void {
  const mine = isPerson(before.author, editor);
  const [changed] = changedKeys(before, after, mine ? ['text', 'to', 'editedAt', 'reactions'] : ['reactions']);
  if (changed !== undefined) refuse(mine ? `${where} has another "${changed}" than it had.` : `${where} is not ${editor.name}'s to change ("${changed}").`);
  if (mine && changedKeys(before, after, ['reactions']).length) {
    checkWords(after, where);
    if (!isTime(after.editedAt)) refuse(`${where} was edited and does not say when.`);
  }
  checkReactions(before.reactions, after.reactions, editor, where);
}

const AGENT_STATES = ['pending', 'delivered', 'replied'];
const SEND_STATES = ['unknown', 'failed', 'inbox', 'delivered'];
const shortTexts = (value: Json, but: string): boolean => Object.entries(value).every(([key, text]) => key === but || (typeof text === 'string' && text.length <= NAME_MAX));

/** What a thread says of an agent's work on it. The site only shows it: nobody's agent is woken by it. */
function checkMarks(before: Json | undefined, after: Json, where: string): void {
  const { agent, delivery } = after;
  if (!same(before?.agent, agent) && !optional(agent, (state) => isRecord(state) && AGENT_STATES.includes(String(state.status)) && shortTexts(state, 'status'))) refuse(`${where} has agent marks that are none.`);
  if (!same(before?.delivery, delivery) && !optional(delivery, (state) => isRecord(state) && SEND_STATES.includes(String(state.state)) && shortTexts(state, 'state'))) refuse(`${where} has agent marks that are none.`);
}

/** Open, or resolved by whom: as it was, or as this person or an agent of theirs left it. */
function checkStatus(before: Json | undefined, after: Json, editor: LinkEditor, where: string): void {
  const stateOf = (thread: Json | undefined): Json => ({ status: thread?.status, resolvedAt: thread?.resolvedAt, resolvedBy: thread?.resolvedBy });
  if (before && same(stateOf(before), stateOf(after))) return;
  const { status, resolvedAt, resolvedBy } = after;
  if (status === 'open' && resolvedAt === undefined && resolvedBy === undefined) return;
  if (status !== 'resolved') refuse(`${where} is neither open nor resolved.`);
  if (!isTime(resolvedAt)) refuse(`${where} is resolved and does not say when.`);
  const nameTaken = resolvedBy === undefined && before?.resolvedBy !== undefined && before.resolvedAt === resolvedAt;
  if (nameTaken || !optional(resolvedBy, (author) => mayWriteAs(author, editor))) refuse(`${where} is resolved by somebody else than ${editor.name} or an agent.`);
}

const PLACED = (thread: Json): boolean => typeof thread.anchor === 'string' && optional(thread.location, isRecord);

/** A `comments.json` as its readers take it: with its threads that are any, each with the number every reader gives it. */
interface Comments {
  file: Json;
  threads: Map<string, Json>;
  /** Where each message is. */
  messages: Map<string, { thread: string; message: Json }>;
  numbers: Map<string, number>;
  next: number;
}

const numberOf = (value: unknown): number | undefined => (Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : undefined);

function readComments(file: unknown): Comments {
  const found = listOf(isRecord(file) ? file.threads : undefined).filter(isRecord);
  const numbers = new Map<string, number>();
  const taken = new Set<number>();
  const unnumbered: Array<{ thread: Json; index: number }> = [];
  for (const [index, thread] of found.entries()) {
    const n = numberOf(thread.n);
    if (n !== undefined && !taken.has(n)) {
      taken.add(n);
      numbers.set(String(thread.id), n);
    } else unnumbered.push({ thread, index });
  }
  let next = Math.max(numberOf(isRecord(file) ? file.next : undefined) ?? 1, ...[...taken].map((n) => n + 1));
  // `numberThreads` in the server SDK: in the order they were made.
  unnumbered.sort((a, b) => String(a.thread.createdAt ?? '').localeCompare(String(b.thread.createdAt ?? '')) || a.index - b.index);
  for (const { thread } of unnumbered) numbers.set(String(thread.id), next++);
  const threads = new Map(found.map((thread) => [String(thread.id), thread]));
  const messages = new Map([...threads].flatMap(([id, thread]) => listOf(thread.messages).filter(isRecord).map((message) => [String(message.id), { thread: id, message }] as const)));
  return { file: isRecord(file) ? file : {}, threads, messages, numbers, next };
}

const parsed = (text: string | null): unknown => {
  try {
    return text === null ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
};

function checkComments(before: Comments, file: unknown, editor: LinkEditor): void {
  if (!isRecord(file) || !Array.isArray(file.threads) || !file.threads.every((thread) => isRecord(thread) && typeof thread.id === 'string')) return refuse('it holds no list of threads.');
  if (file.version !== 1 || changedKeys(before.file, file, ['version', 'next', 'threads']).length) refuse('it is not a list of comments as this site keeps them.');
  const next = file.next === undefined ? undefined : (numberOf(file.next) ?? Infinity);
  if ((next ?? 1) < (numberOf(before.file.next) ?? 1) || (next ?? 1) > Math.max(NUMBER_MAX, before.next)) refuse('its next number is not one that goes on from the last.');
  const threads = file.threads as Json[];
  const [seen, seenMessages, taken] = [new Set<string>(), new Set<string>(), new Set<number>()];
  for (const thread of threads) {
    const id = thread.id as string;
    const known = before.threads.get(id);
    const n = numberOf(thread.n);
    const where = `The thread ${known ? `#${before.numbers.get(id)}` : n === undefined ? id : `#${n}`}`;
    if (seen.has(id)) refuse(`${where} is there twice.`);
    seen.add(id);
    if (thread.n !== undefined && (n === undefined || taken.has(n))) refuse(`${where} has a number that is another thread's, or none.`);
    if (n !== undefined) taken.add(n);
    if (known) {
      if (n === undefined ? known.n !== undefined : n !== before.numbers.get(id)) refuse(`${where} has another number than it had.`);
      const [changed] = changedKeys(known, thread, ['n', 'anchor', 'location', 'updatedAt', 'status', 'resolvedAt', 'resolvedBy', 'agent', 'delivery', 'messages']);
      if (changed !== undefined) refuse(`${where} has another "${changed}" than it had.`);
      if (!same([known.anchor, known.location], [thread.anchor, thread.location]) && !PLACED(thread)) refuse(`${where} is nowhere.`);
    } else {
      if (!ID.test(id) || !PLACED(thread) || typeof thread.label !== 'string' || thread.label.length > LABEL_MAX || !optional(thread.detail, (detail) => typeof detail === 'string' && detail.length <= DETAIL_MAX)) refuse(`${where} is new and is no thread.`);
      if ((n ?? 1) > NUMBER_MAX) refuse(`${where} has a number that is none.`);
      if (!isTime(thread.createdAt)) refuse(`${where} has no time.`);
    }
    if (!same(known?.updatedAt, thread.updatedAt) && !isTime(thread.updatedAt)) refuse(`${where} has no time.`);
    checkStatus(known, thread, editor, where);
    checkMarks(known, thread, where);
    if (!Array.isArray(thread.messages) || !thread.messages.length) refuse(`${where} has no messages.`);
    for (const message of thread.messages as unknown[]) {
      if (!isRecord(message) || typeof message.id !== 'string') return refuse(`${where} has a message that is none.`);
      const which = `A message of ${where.replace('The', 'the')} (${message.id})`;
      if (seenMessages.has(message.id)) refuse(`${which} is there twice.`);
      seenMessages.add(message.id);
      const earlier = before.messages.get(message.id);
      if (!earlier) checkNewMessage(message, editor, which);
      else if (earlier.thread !== id) refuse(`${which} is in another thread than it was.`);
      else checkKnownMessage(earlier.message, message, editor, which);
    }
  }
}

/**
 * Why a new `comments.json` is not one this person could have made of the one that is there, or null when it is.
 * Threads and messages may be gone: an editor deletes any. `before`, `after`: the files' text, null for no file.
 */
export function commentsRefusal(before: string | null, after: string | null, editor: LinkEditor): string | null {
  if (after === null) return null;
  const file = parsed(after);
  try {
    if (file === undefined) refuse('it is not JSON.');
    checkComments(readComments(parsed(before)), file, editor);
    return null;
  } catch (error) {
    if (error instanceof Refusal) return error.message;
    throw error;
  }
}

/** Why a file of `_comments/` is not this person's to write (`deleted`: to delete), or null. `comments`: as they are after it. */
export function commentPictureRefusal(path: string, deleted: boolean, comments: string | null, editor: LinkEditor): string | null {
  const [id = '', file, ...more] = path.slice(COMMENT_PICTURES.length).split('/');
  if (more.length || !['marked.png', 'thumb.webp'].includes(file ?? '') || !isAnnotationMessageId(id)) return 'is not the picture of a comment';
  const message = readComments(parsed(comments)).messages.get(id)?.message;
  if (deleted && !message) return null;
  return message && isPerson(message.author, editor) ? null : `is the picture of a comment that is not ${editor.name}'s`;
}
