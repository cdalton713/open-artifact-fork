/**
 * The live board: the sync engine bound to the board codec, with helpers to
 * read and change the board's content and title.
 */

import type { BoardConnection } from './room-link.ts';
import { textRecovery, watchPendingText, type TextRecovery } from './text-recovery.ts';
import { needsMeetingSave } from '../meeting.ts';
import { BOARD_OUT_OF_STORAGE, BOARD_RECORD_CODEC, composeBoard, elementIdOfPath, type DocumentMap, type DocumentValue, type OrderCarry } from '../codec.ts';
import { paintUpkeep, refusalOnBoard } from './paint-upkeep.ts';
import { persistedElementByDerived } from '../derived.ts';
import type { ElementMeasures } from '../geometry.ts';
import { canonicalValuesEqual } from '../json.ts';
import { normalizeElement, parseBoardContent } from '../normalize.ts';
import { mapPageElements, pageElements } from '../pages.ts';
import { MAX_BOARD_ELEMENTS, type Board, type BoardContent, type BoardElement, type DrawingStyle, type ElementId } from '../schema.ts';
import { storedStickerOrder } from '../table-stickers.ts';
import { holdsAll, joinElementText, typedOn } from '../text/offline-merge.ts';
import { followStickerHosts, rebindStickersToHosts, unmarkFollowedStickers } from '../sticker-hosts.ts';
import { createLiveStore, type LiveCache, type LiveCodec, type LiveStore } from './engine.ts';
import { SYSTEM_TIMERS, type SyncTimers, type SyncTransport } from './transport.ts';

/**
 * After someone else moves a sticker's host, the stickers that followed it
 * on this page are written back after about this long (times 1–3, so pages
 * rarely write together).
 */
export const STICKER_FOLLOW_WRITE_DELAY_MS = 1000;

/**
 * `next` with every part that equals `previous` replaced by the previous
 * object (elements, timer, inks, claims, pages), so renders and memoized geometry
 * keep their identity. Returns `previous` itself when nothing changed.
 */
export function shareUnchangedContent(previous: BoardContent, next: BoardContent): BoardContent {
  if (previous === next) return previous;
  const before = new Map(previous.elements.map((element) => [element.id, element]));
  let sameElements = previous.elements.length === next.elements.length;
  const elements = next.elements.map((element, index): BoardElement => {
    const old = before.get(element.id);
    // A derived element equals its old copy only when both store the same twin.
    const kept =
      old !== undefined &&
      (old === element ||
        (canonicalValuesEqual(old, element) && canonicalValuesEqual(persistedElementByDerived.get(old), persistedElementByDerived.get(element))))
        ? old
        : element;
    if (kept !== previous.elements[index]) sameElements = false;
    return kept;
  });
  const share = <V>(a: V | undefined, b: V | undefined): V | undefined => (a === b || (a !== undefined && b !== undefined && canonicalValuesEqual(a, b)) ? a : b);
  const order = storedStickerOrder.get(next.elements);
  if (order) storedStickerOrder.set(sameElements ? previous.elements : elements, order);
  const timer = share(previous.timer, next.timer);
  const inks = share(previous.inks, next.inks);
  const claimed = share(previous.claimed, next.claimed);
  const meeting = share(previous.meeting, next.meeting);
  const pages = share(previous.pages, next.pages);
  const paged = share(previous.paged, next.paged);
  if (
    sameElements &&
    timer === previous.timer &&
    inks === previous.inks &&
    claimed === previous.claimed &&
    meeting === previous.meeting &&
    pages === previous.pages &&
    paged === previous.paged &&
    next.pinnedStyle === previous.pinnedStyle &&
    next.snap === previous.snap
  ) {
    return previous;
  }
  return {
    elements: sameElements ? previous.elements : elements,
    ...(timer !== undefined ? { timer } : {}),
    ...(inks !== undefined ? { inks } : {}),
    ...(claimed !== undefined ? { claimed } : {}),
    ...(meeting ? { meeting } : {}),
    ...(next.pinnedStyle !== undefined ? { pinnedStyle: next.pinnedStyle } : {}),
    ...(next.snap !== undefined ? { snap: next.snap } : {}),
    ...(pages !== undefined ? { pages } : {}),
    ...(paged !== undefined ? { paged } : {}),
  };
}

/** {@link shareUnchangedContent} for a whole board. */
export function shareUnchangedBoard(previous: Board, next: Board): Board {
  const content = shareUnchangedContent(previous.content, next.content);
  return content === previous.content && next.title === previous.title ? previous : { title: next.title, content };
}

/** Elements whose words two people's edits are joined in. */
const JOINED_TYPES: ReadonlySet<unknown> = new Set<BoardElement['type']>(['note', 'shape', 'text']);

/** The words of a stored element, when they are joined. */
const storedWords = (stored: DocumentValue): string | undefined =>
  JOINED_TYPES.has(stored.type) ? (typeof stored.text === 'string' ? stored.text : '') : undefined;

/** How long after the last typing an open text editor may still show the words it had before someone else's were joined in. */
export const OPEN_TYPING_MS = 3000;

/** An element's words after an edit made out of reach meets what someone else stored; `undefined` when the edit left them alone. */
function joinedWords(theirs: DocumentValue, mine: DocumentValue, [base, ...sent]: readonly DocumentValue[]): string | undefined {
  const own = storedWords(mine);
  const stored = storedWords(theirs);
  const before = base && storedWords(base);
  if (own === undefined || stored === undefined || before === undefined || own === before) return undefined;
  const versions = sent.map(storedWords).filter((text): text is string => text !== undefined);
  if (versions.includes(own) && holdsAll(stored, own)) return stored;
  return joinElementText(stored, own, [before, ...versions.filter((text) => text !== own)]);
}

/**
 * The board codec as the engine needs it. `parseContent` normalizes the
 * composed content (the editor may add steps, such as moving stickers with
 * their hosts). `onJoined` hears each element whose words someone else's were
 * joined into, with the words as this page had them.
 */
export function createBoardLiveCodec(
  parseContent: (raw: unknown) => BoardContent = parseBoardContent,
  onCompose?: (documents: DocumentMap, carry: OrderCarry) => void,
  onJoined?: (id: ElementId, own: string) => void,
  meeting = true,
  recovery?: TextRecovery,
  onLocalDocuments?: (documents: DocumentMap) => void,
): LiveCodec<Board, OrderCarry> {
  const known = new Map<string, string[]>();
  return {
    collections: meeting ? BOARD_RECORD_CODEC.collections : BOARD_RECORD_CODEC.collections.filter(name => name !== 'layout'),
    metaPath: BOARD_RECORD_CODEC.metaPath,
    decompose(board, previous, carry) {
      const docs = BOARD_RECORD_CODEC.decompose(board, previous, carry);
      const next = recovery ? recovery.save(docs, previous) : docs;
      onLocalDocuments?.(next);
      return next;
    },
    compose(documents) {
      recovery?.read(documents);
      const composed = composeBoard(documents, meeting, known);
      onCompose?.(documents, composed.carry);
      return { value: { title: composed.title, content: parseContent(composed.content) }, carry: composed.carry };
    },
    patchWith(patch, document) {
      if (typeof patch.html === 'string' && document.pasted !== undefined) return { ...patch, pasted: document.pasted };
    },
    replaceOnly: BOARD_RECORD_CODEC.replaceOnly,
    refuse: BOARD_RECORD_CODEC.refuse,
    share: shareUnchangedBoard,
    joinOffline(path, theirs, mine, bases) {
      const id = elementIdOfPath(path);
      const text = id === undefined ? undefined : joinedWords(theirs, mine, bases);
      if (id === undefined || text === undefined) return undefined;
      const own = storedWords(mine)!;
      if (text !== own) onJoined?.(id, own);
      return { text };
    },
  };
}

type WordedElement = Extract<BoardElement, { type: 'note' | 'shape' | 'text' }>;
const hasJoinedWords = (element: BoardElement): element is WordedElement => JOINED_TYPES.has(element.type);

/** Options of {@link createLiveBoardDocument}. */
export interface LiveBoardOptions {
  transport: SyncTransport;
  connection?: BoardConnection;
  meeting?: boolean;
  /** Keeps a saved copy on the device, shown while the store is out of reach. */
  cache?: LiveCache;
  /** Viewers never write. */
  readOnly?: boolean;
  timers?: SyncTimers;
  formatTime?: (epochMs: number) => string;
  /** The board shown while loading. */
  initial?: Board;
  /** Normalizes composed content (default: `parseBoardContent`); stickers then follow their hosts. */
  parseContent?: (raw: unknown) => BoardContent;
  /** The page's measured sizes, so stickers find their hosts as drawn. */
  measures?: () => ElementMeasures | undefined;
}

/** A live board. */
export interface LiveBoardDocument extends LiveStore<Board> {
  content(): BoardContent;
  title(): string;
  /** Replaces the content (title kept). */
  setContent(content: BoardContent): boolean;
  /** Changes the content with a function of the current one. */
  updateContent(updater: (content: BoardContent) => BoardContent): boolean;
  setTitle(title: string): boolean;
  /** Pins a style for the agent's next drawings, or takes the pin off (`false`). Not an undo step. */
  setPinnedStyle(style: DrawingStyle | false): boolean;
  /** Turns snap to grid on or off for everyone. Not an undo step: content set later keeps it. */
  setSnap(on: boolean): boolean;
  /** Whether the stored board holds more items than a board shows ({@link MAX_BOARD_ELEMENTS}); the rest are left out. */
  holdsMore(): boolean;
  hasStorageRefusal(): boolean;
}

/** Whether `raw` content holds more valid elements than `parsed` kept because of {@link MAX_BOARD_ELEMENTS}. */
export function holdsMoreThanShown(raw: unknown, parsed: BoardContent): boolean {
  if (parsed.elements.length < MAX_BOARD_ELEMENTS) return false;
  const stored = typeof raw === 'object' && raw !== null && Array.isArray((raw as { elements?: unknown }).elements) ? (raw as { elements: unknown[] }).elements : [];
  if (stored.length <= parsed.elements.length) return false;
  const taken = new Set<ElementId>();
  let valid = 0;
  for (const each of stored) {
    const element = normalizeElement(each, taken);
    if (element === undefined) continue;
    taken.add(element.id);
    valid += 1;
    if (valid > parsed.elements.length) return true;
  }
  return false;
}

/** An empty board. */
export const EMPTY_BOARD: Board = { title: '', content: { elements: [] } };

/** `content` pinning `style` (none when `undefined`), or `content` itself when it already does. */
function withPin(content: BoardContent, style: DrawingStyle | false | undefined): BoardContent {
  if (content.pinnedStyle === style) return content;
  const { pinnedStyle: _pinned, ...rest } = content;
  return style === undefined ? rest : { ...rest, pinnedStyle: style };
}

/** `content` with snap to grid set to `snap` (unset when `undefined`), or `content` itself when it already is. */
function withSnap(content: BoardContent, snap: boolean | undefined): BoardContent {
  if (content.snap === snap) return content;
  const { snap: _snap, ...rest } = content;
  return snap === undefined ? rest : { ...rest, snap };
}

/** `content` with `elements`, or `content` itself when they are the same array. */
function withElements(content: BoardContent, elements: readonly BoardElement[]): BoardContent {
  if (elements === content.elements) return content;
  const copy = [...elements];
  const stored = storedStickerOrder.get(elements);
  if (stored) storedStickerOrder.set(copy, stored);
  return { ...content, elements: copy };
}

/**
 * The board's elements with each page's stickers following their hosts there
 * (`followStickerHosts`). Remembers the order the file has when a vote was
 * lifted over its table.
 */
function followedStickers(content: BoardContent, measures: ElementMeasures | undefined): readonly BoardElement[] {
  let lifted = false;
  const elements = mapPageElements(content, (here) => {
    const followed = followStickerHosts(here, measures);
    lifted ||= storedStickerOrder.has(followed);
    return followed;
  });
  if (lifted) storedStickerOrder.set(elements, content.elements.map((element) => element.id));
  return elements;
}

/**
 * Creates a live board and starts loading it.
 *
 * Stickers sit on hosts: when someone else moves a host, its stickers
 * follow it on load as derived elements (shown moved, stored unmoved), and
 * a writing page stores the followed positions a moment later. Local edits
 * refresh the stickers' host records. Both look at one page of the board at
 * a time: what is in the same spot on another page is no host.
 */
export function createLiveBoardDocument(options: LiveBoardOptions): LiveBoardDocument {
  const parse = options.parseContent ?? parseBoardContent;
  const measures = options.measures ?? (() => undefined);
  const timers = options.timers ?? SYSTEM_TIMERS;
  let more = false;
  const ownWords = new Map<ElementId, { text: string; at: number }>();
  const recovery = textRecovery(timers, options.connection);
  const db = options.transport;
  const paints = paintUpkeep(() => store, db, timers);
  const store: LiveStore<Board> = createLiveStore<Board>({
    transport: {
      list: collection => db.list(collection),
      ...(db.listing && { listing: db.listing.bind(db) }),
      get: path => db.get(path),
      onChange: receive => db.onChange(receive),
      write: writes => recovery.line.track(db.write(writes)),
    },
    codec: createBoardLiveCodec(
      (raw) => {
        const parsed = parse(raw);
        more = holdsMoreThanShown(raw, parsed);
        return withElements(parsed, followedStickers(parsed, measures()));
      },
      paints.observe,
      (id, text) => ownWords.set(id, { text, at: timers.now() }),
      options.meeting,
      recovery,
      paints.stage,
    ),
    initial: options.initial ?? EMPTY_BOARD,
    ...(options.cache !== undefined ? { cache: options.cache } : {}),
    ...(options.readOnly !== undefined ? { readOnly: options.readOnly } : {}),
    ...(options.timers !== undefined ? { timers: options.timers } : {}),
    ...(options.formatTime !== undefined ? { formatTime: options.formatTime } : {}),
  });
  const stopRecovery = watchPendingText(store, db, recovery, timers);
  /**
   * `content` with typing that goes on from words this page had before
   * someone else's were joined in (an open text editor still shows them)
   * joined with the words on the board. After a pause it is taken as it is:
   * by then a person may be taking the joined words out again.
   */
  const joinOpenTyping = (content: BoardContent): BoardContent => {
    if (ownWords.size === 0) return content;
    const shown = new Map(store.value().content.elements.map((element) => [element.id, element]));
    const elements = content.elements.map((element): BoardElement => {
      const own = ownWords.get(element.id);
      const now = shown.get(element.id);
      if (own === undefined || !hasJoinedWords(element) || now === undefined || !hasJoinedWords(now) || element.text === now.text) return element;
      if (timers.now() - own.at >= OPEN_TYPING_MS || !typedOn(element.text, own.text, now.text)) {
        ownWords.delete(element.id);
        return element;
      }
      ownWords.set(element.id, { text: element.text, at: timers.now() });
      return { ...element, text: joinElementText(now.text, element.text, [own.text]) };
    });
    return withElements(content, elements);
  };
  const setContent = (typed: BoardContent): boolean => {
    const board = store.value();
    if (typed === board.content) return store.canEdit();
    const content = joinOpenTyping(typed);
    const measured = measures();
    const elements = mapPageElements(content, (here, page) => rebindStickersToHosts(pageElements(board.content, page), here, measured));
    const next = withSnap(withPin(withElements(content, elements), board.content.pinnedStyle), board.content.snap);
    // History can restore a section, but it must not rewind the meeting feed.
    return store.commit({ title: board.title, content: board.content.meeting && next.meeting !== board.content.meeting
      ? { ...next, meeting: board.content.meeting } : next });
  };

  // Store the positions of stickers that followed a host someone else moved.
  let settleTimer: unknown;
  let firstRemoteAt: number | undefined;
  const scheduleStickerWrite = (retried = false): void => {
    timers.clearTimeout(settleTimer);
    const delay = STICKER_FOLLOW_WRITE_DELAY_MS * (1 + 2 * timers.random());
    const dueAt = timers.now() + delay;
    settleTimer = timers.setTimeout(() => {
      // The page slept through the delay: wait once more so a waking page does not write stale positions.
      if (!retried && timers.now() - dueAt >= STICKER_FOLLOW_WRITE_DELAY_MS) return scheduleStickerWrite(true);
      firstRemoteAt = undefined;
      if (store.getSnapshot().loadState !== 'live') return;
      const board = store.value();
      const elements = unmarkFollowedStickers(board.content.elements);
      if (elements !== board.content.elements) store.commit({ title: board.title, content: withElements(board.content, elements) });
    }, delay);
  };
  // Only an editable live document can publish a projection. A second editor
  // may have saved it while we were waiting. Always read the latest value.
  let meetingTimer: unknown;
  let lastLayout: BoardContent['meeting'];
  const unsubscribe = store.subscribe((change) => {
    const layout = store.value().content.meeting;
    if (layout && layout !== lastLayout && needsMeetingSave(layout) && store.getSnapshot().loadState === 'live' && store.canEdit()) {
      lastLayout = layout;
      timers.clearTimeout(meetingTimer);
      meetingTimer = timers.setTimeout(() => {
        const board = store.value();
        if (board.content.meeting !== layout || !store.canEdit() || store.getSnapshot().loadState !== 'live') return;
        store.commit({ ...board });
      }, 250 + timers.random() * 500);
    }
    if (!change.remote || !store.canEdit()) return;
    firstRemoteAt ??= timers.now();
    // A steady stream of remote edits must not postpone the write forever.
    if (timers.now() - firstRemoteAt <= 5 * STICKER_FOLLOW_WRITE_DELAY_MS) scheduleStickerWrite();
  });

  return {
    ...store,
    content: () => store.value().content,
    title: () => store.value().title,
    holdsMore: () => more,
    hasStorageRefusal: () => refusalOnBoard(store.value().content.elements, store.refusedPaths(BOARD_OUT_OF_STORAGE)),
    setContent,
    updateContent: (updater) => setContent(updater(store.value().content)),
    setTitle(title) {
      const board = store.value();
      return title === board.title ? store.canEdit() : store.commit({ title, content: board.content });
    },
    setPinnedStyle(style) {
      const board = store.value();
      return style === board.content.pinnedStyle ? store.canEdit() : store.commit({ title: board.title, content: withPin(board.content, style) });
    },
    setSnap(on) {
      const board = store.value();
      return on === board.content.snap ? store.canEdit() : store.commit({ title: board.title, content: withSnap(board.content, on) });
    },
    dispose() {
      unsubscribe();
      timers.clearTimeout(meetingTimer);
      timers.clearTimeout(settleTimer);
      paints.stop();
      stopRecovery();
      store.dispose();
    },
  };
}
