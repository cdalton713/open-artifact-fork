/**
 * What people do with comments: start a thread on the selection, a cell or a paragraph; reply, edit, react, resolve,
 * delete, copy a link; and open a thread where it is. Messages that @mention the agent are addressed to it and hand it
 * the thread.
 */
import { proposalParts } from '@openartifactsai/docs-core';
import type { CommentAnnotationInput, CommentThread, JsonRecord } from '@openartifactsai/runtime';
import { COMMENT_TEXT_BYTES, COMMENT_TOO_LONG, agentTargetOf, announce, applyAgentTarget, commentTextBytes, dropAgentTarget } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { uiText } from '@openartifactsai/ui/language';
import { type EditorState, NodeSelection } from 'prosemirror-state';
import { leafLabel } from '../editor/node-views.ts';
import { views as visuals } from '../visuals/view.ts';
import { CellSelection } from 'prosemirror-tables';
import type { EditorView } from 'prosemirror-view';
import { docClient, maybeDocClient } from '../app/doc-client.ts';
import { maybeSession } from '../app/session.ts';
import { getDocs, setDocs } from '../app/store.ts';
import { currentView, useEditor } from '../editor/format.ts';
import { holdKeysFor } from '../editor/held-keys.ts';
import { isCutOff } from '../offline/connection.ts';
import { NEEDS_CONNECTION } from '../offline/words.ts';
import { rangesOf as suggestionRanges } from '../suggest/positions.ts';
import { type SuggestionReplyTarget, keepReplyDraft, replyTooLate, takeReplyDraft } from '../suggest/reply.ts';
import { outcomeOfSuggestion } from '../suggest/talks.ts';
import { commentCells, mixesCellsAndText } from '../tables/comment-cells.ts';
import { type DocAnchor, anchorLocation, cellsDetail, cellsLabel, quoteDetail, quoteLabel, withoutPlace } from './anchor.ts';
import { blockIdAt, idsOfRange, rangeOfBlock, rangeOfIds, textUnits, unitRange } from './anchor-map.ts';
import { assignText, assigneeOf, assignedLabel } from './assign.ts';
import { quotedWords } from './earlier-version.ts';
import { type SendParts, handOver } from './hand-over.ts';
import { replyWakes } from './judge.ts';
import { WILL_POST, keepAct, keepWords, openForReply, replyOptions } from './kept.ts';
import { AGENT_KEY, mentionsIn } from './mentions.ts';
import { type OutboxItem, isNetworkError, newId } from './outbox.ts';
import { alreadySaying } from './posting.ts';
import { type SuggestionReplyPlace, refusalReason, showRefused, suggestionReplyAdvice } from './refused.ts';
import { revealThread } from './reveal.ts';
import { docsSelectionSnapshot, sendParts, tabWhere } from './send-parts.ts';
import { goneTarget } from './target.ts';
import { docPlace } from './doc-space.ts';
import {
  type Composer,
  NEW_THREAD,
  agentName,
  canAskAgent,
  canComment,
  docComments,
  mentionCandidates,
  myName,
  putThread,
  setActive,
  setComposerAside,
  setCommentUi,
  threadById,
  useCommentUi,
} from './store.ts';
import { linkNotCopied, writeText } from '../selbar/copy-link.ts';
import { docLinkBase } from '../selbar/navigate.ts';
import { type ThreadAct, seenWith } from './thread-acts.ts';
import { commentLink, isOwn, reactedByMe } from './threads.ts';

const failed = (title: string) => (error: unknown) => {
  toast.add({ title, description: error instanceof Error ? error.message : String(error) });
};

const capability = () => maybeSession()?.comments ?? null;

/** The text as sent: trimmed, never cut (a longer one is refused, {@link refusedAsTooLong}). */
const bodyOf = (text: string) => text.trim();

/**
 * Whether a message is over the comment limit ({@link COMMENT_TEXT_BYTES}, UTF-8 bytes, the `@agent` in front
 * included): then the page says {@link COMMENT_TOO_LONG} and nothing is sent, so the draft stays for the person to
 * shorten.
 */
function refusedAsTooLong(body: string): boolean {
  if (commentTextBytes(body) <= COMMENT_TEXT_BYTES) return false;
  toast.add({ title: COMMENT_TOO_LONG });
  return true;
}

/** Who a message is addressed to, from its @mentions; `name`: the agent it goes to. */
function addressees(text: string, name = agentName()): string[] {
  const { threads } = docComments.store.getState();
  const { peers } = useCommentUi.getState();
  return mentionsIn(text, mentionCandidates(threads, peers, myName(), canAskAgent() ? { name } : null));
}

/** What a new thread's send to the agent shows: the words typed, and what the thread is on (its tab, when several). */
function newThreadParts(typed: string, composer: Composer): SendParts {
  const files = getDocs().project?.files ?? [];
  const tab = composer.anchor.tab;
  const where = files.length > 1 ? tabWhere(files.find(file => file.id === tab)?.name) : undefined;
  const block = typeof composer.location.block === 'string' ? composer.location.block : null;
  const place = { anchor: composer.anchor, label: composer.label, block, ...(composer.quote ? { quote: composer.quote } : {}), ...(composer.chip ? { chip: true } : {}) };
  return sendParts(typed, docsSelectionSnapshot(place, where));
}

/** The one person the text @mentions, whom sending it can assign the thread to; `null` when it names none or several. */
export function assignableIn(text: string, name = agentName()): string | null {
  if (!myName()) return null;
  const people = addressees(text, name).filter(key => key !== AGENT_KEY);
  return people.length === 1 ? people[0]! : null;
}

/** The text @mentions the agent: it goes to the agent whatever "Send to agent" says. */
export const mentionsAgent = (text: string, name = agentName()): boolean => canAskAgent() && addressees(text, name).includes(AGENT_KEY);

/** Whether the reply box's "Send to agent" starts checked: the reply would go on a talk with the agent. */
export function replyGoesToAgent(thread: CommentThread, text: string): boolean {
  if (!canAskAgent()) return false;
  if (mentionsAgent(text)) return true;
  return replyWakes(thread, text, myName() ?? '', addressees(text));
}

/** The text addressed to the agent: an `@agent` in front unless it already names it. */
const toAgent = (text: string, name = agentName()): string => (mentionsAgent(text, name) ? text : `@${name} ${text}`);

/** The comment an Ask posts for `text` (what the agent chip's thread says), to check its length before the chip goes in. */
export const askedComment = (text: string): string => toAgent(bodyOf(text));

/** Whether an Ask's comment is over the comment limit; says so when it is (see {@link refusedAsTooLong}). */
export const askRefusedAsTooLong = (text: string): boolean => refusedAsTooLong(askedComment(text));

/** Margin comments come back into view when a comment is started. */
function showMargin(): void {
  if (getDocs().comments === 'hidden') setDocs({ comments: 'margin' });
}

/** The words around a range: its paragraph, for the agent's context. */
function aroundText(state: EditorState, from: number, to: number): string {
  const $from = state.doc.resolve(from);
  const $to = state.doc.resolve(to);
  if ($from.parent !== $to.parent || !$from.parent.isTextblock) return '';
  return $from.parent.textBetween(0, $from.parent.content.size, ' ', leafLabel);
}

/** The most characters a thread hangs on; a longer selection keeps its beginning. */
const SELECTION_MAX = 4096;

/** Where a selection of more than {@link SELECTION_MAX} characters is cut, or `null` when it fits. */
function clampedEnd(state: EditorState, from: number, to: number): number | null {
  const units = textUnits(state.doc, from, to);
  let kept = 0;
  for (let index = 0; index < units.starts.length; index++) {
    if (units.starts[index] === -1) continue;
    if (kept === SELECTION_MAX) return unitRange(units, 0, index)?.to ?? null;
    kept += 1;
  }
  return null;
}

/** A composer for the words between two positions of the open tab (`null` when they have no words). */
function wordsComposer(view: EditorView, tab: string, from: number, until: number): Composer | null {
  const open = docClient().openTabOf(tab);
  if (!open) return null;
  const cut = clampedEnd(view.state, from, until);
  const to = cut ?? until;
  const range = idsOfRange(view.state.doc, open.binding.shadow, from, to);
  if (!range) return null;
  const words = view.state.doc.textBetween(from, to, '\n', leafLabel);
  const anchor: DocAnchor = { kind: 'words', tab, range, places: [] };
  return {
    anchor,
    label: quoteLabel(words),
    detail: quoteDetail(words, aroundText(view.state, from, to)),
    location: anchorLocation(anchor, blockIdAt(view.state.doc, from)),
    text: '',
    quote: words,
    ...(cut !== null ? { clamped: true } : {}),
  };
}

/** A composer for the text block holding a position: on its words, or on the block itself while it has none. */
function blockComposer(view: EditorView, tab: string, pos: number): Composer | null {
  const $pos = view.state.doc.resolve(pos);
  const block = $pos.parent;
  if (!block.isTextblock) return null;
  const start = $pos.start();
  const end = $pos.end();
  if (block.content.size > 0) return wordsComposer(view, tab, start, end);
  const bid = block.attrs.bid as string | null;
  if (!bid) return null;
  const anchor: DocAnchor = { kind: 'block', tab, block: bid };
  return { anchor, label: 'Empty paragraph', location: anchorLocation(anchor, bid), text: '' };
}

/** A composer for the selected cells: one cell, or several of one table (a range, a row, a column, the table). */
function cellComposer(tab: string, selection: CellSelection): Composer | null {
  const picked = commentCells(selection);
  if (!picked) return null;
  if (picked.cells.length === 1) {
    const cell = selection.$anchorCell.nodeAfter;
    const words = cell?.textContent ?? '';
    const anchor: DocAnchor = { kind: 'cell', tab, cell: picked.cells[0]! };
    return {
      anchor,
      label: words ? quoteLabel(words) : 'Table cell',
      detail: words ? quoteDetail(words, '') : 'An empty table cell',
      location: anchorLocation(anchor, null),
      text: '',
      ...(words ? { quote: words } : {}),
    };
  }
  const anchor: DocAnchor = { kind: 'cells', tab, cells: picked.cells, ...(picked.table ? { table: picked.table } : {}) };
  return {
    anchor,
    label: cellsLabel(picked.shape),
    detail: cellsDetail(picked.shape, picked.words),
    location: anchorLocation(anchor, null),
    text: '',
    ...(picked.words ? { quote: picked.words } : {}),
  };
}

/** Why a selection that takes in table cells and text around them (or two tables) gets no comment. */
const CELLS_AND_TEXT = uiText('Comments attach to text or to table cells; select some text, or cells inside one table, and comment again.');

/** What a selection gets: a composer, a refusal saying why not (a string), nothing to comment on (`null`). */
type Picked = Composer | string | null;

function openComposer(composer: Picked): boolean {
  if (!composer || typeof composer === 'string') {
    toast.add({ title: uiText('Couldn’t comment on this'), description: composer || uiText('Select some words, table cells or a paragraph with text.') });
    return false;
  }
  showMargin();
  docComments.store.getState().setActive(null);
  setComposerAside();
  dropAgentTarget('new');
  setCommentUi(state => ({ composer, composerOpened: state.composerOpened + 1, activePlace: null, editing: null }));
  holdKeysFor('comment');
  return true;
}

/**
 * The editor shown now and its tab. A thread takes the selection as it is when the person asks for it: what they
 * typed is in the model already (each edit goes in as it is made), so its words have ids before they reach the server.
 */
function shownView(): { view: EditorView; tab: string } | null {
  const tab = useEditor.getState().tab;
  const view = currentView();
  return tab && view ? { view, tab } : null;
}

/** Whether the selection can take a comment: words, a cell. */
export function selectionCommentable(state: EditorState | null): boolean {
  if (!state || !canComment()) return false;
  if (state.selection instanceof CellSelection) return true;
  return !state.selection.empty;
}

/** A composer for the selection: its words, its cells, or the paragraph of the caret. */
function selectionComposer(): Picked | undefined {
  if (!canComment()) return undefined;
  const found = shownView();
  if (!found) return undefined;
  const { view, tab } = found;
  const { selection } = view.state;
  if (selection instanceof CellSelection) return cellComposer(tab, selection);
  if (selection instanceof NodeSelection && selection.node.type.name === 'embed') {
    const block = selection.node.attrs.bid;
    const dom = view.nodeDOM(selection.from);
    if (!(dom instanceof HTMLElement) || !block) return null;
    const drawing = visuals.get(dom)?.store.getState();
    const anchor: DocAnchor = { kind: 'block', tab, block, visual: drawing?.part };
    const label = drawing?.label || drawing?.title || 'Widget';
    return { anchor, label: quoteLabel(label), detail: quoteDetail(label, drawing?.title ?? ''), text: '', location: anchorLocation(anchor, block) };
  }
  if (selection.empty) return blockComposer(view, tab, selection.from);
  if (mixesCellsAndText(view.state.doc, selection.from, selection.to)) return CELLS_AND_TEXT;
  return wordsComposer(view, tab, selection.from, selection.to);
}

/**
 * A composer for a thread on `anchor` in the shown tab, as a comment begun there would have (marks drawn on their
 * own hang on words, a cell, cells or a block): its label, what the agent reads about it, and where it is.
 */
export function composerForAnchor(anchor: DocAnchor): Composer {
  const found = shownView();
  const plain: Composer = { anchor, label: anchor.kind === 'doc' ? 'Whole document' : 'Comment', location: anchorLocation(anchor, null), text: '' };
  if (!found || found.tab !== anchor.tab) return plain;
  const { view, tab } = found;
  const doc = view.state.doc;
  switch (anchor.kind) {
    case 'words': {
      const open = docClient().openTabOf(tab);
      const at = open && open.binding.doc === doc ? rangeOfIds(doc, open.binding.shadow, anchor.range) : null;
      const made = at ? wordsComposer(view, tab, at.from, at.to) : null;
      return made ? { ...made, anchor } : plain;
    }
    case 'cell': {
      const at = rangeOfBlock(doc, anchor.cell);
      const words = at ? at.node.textBetween(0, at.node.content.size, ' ', leafLabel).trim() : '';
      return { anchor, label: words ? quoteLabel(words) : 'Table cell', detail: words ? quoteDetail(words, '') : 'An empty table cell', location: anchorLocation(anchor, null), text: '', ...(words ? { quote: words } : {}) };
    }
    case 'cells': {
      const words = anchor.cells
        .map(cell => rangeOfBlock(doc, cell))
        .map(at => (at ? at.node.textBetween(0, at.node.content.size, ' ', leafLabel).trim() : ''))
        .filter(Boolean)
        .join(' | ');
      const shape = { kind: 'cells' as const, n: anchor.cells.length };
      return { anchor, label: cellsLabel(shape), detail: cellsDetail(shape, words), location: anchorLocation(anchor, null), text: '', ...(words ? { quote: words } : {}) };
    }
    case 'block': {
      const at = rangeOfBlock(doc, anchor.block);
      const node = at?.node;
      let alt = '';
      node?.descendants(child => {
        if (!alt && child.type.name === 'media') alt = String(child.attrs.alt ?? '');
        return !alt;
      });
      const words = node ? node.textBetween(0, node.content.size, ' ', leafLabel).trim() : '';
      const kind = node?.type.name === 'table' ? 'Table' : node?.type.name === 'figure' ? 'Picture' : node?.type.name === 'embed' ? 'Chart' : node?.type.name === 'horizontalRule' ? 'Divider' : node?.type.name === 'codeBlock' ? 'Code' : 'Block';
      const label = words ? quoteLabel(words) : alt ? quoteLabel(alt) : node?.isTextblock ? 'Empty paragraph' : kind;
      return { anchor, label, ...(words ? { detail: quoteDetail(words, '') } : {}), location: anchorLocation(anchor, anchor.block), text: '' };
    }
    case 'doc':
      return plain;
  }
}

/** Starts a thread on the selection. */
export async function commentOnSelection(): Promise<boolean> {
  const composer = selectionComposer();
  return composer === undefined ? false : openComposer(composer);
}

/** Starts a thread on a suggestion's words: a reply on its card. */
export async function commentOnSuggestion(target: SuggestionReplyTarget): Promise<boolean> {
  if (!canComment()) return false;
  const found = shownView();
  if (!found || found.tab !== target.tab) return false;
  const { view, tab } = found;
  const ranges = suggestionRanges(view.state.doc, target.suggestId);
  const first = ranges[0];
  const last = ranges.at(-1);
  if (!first || !last) return openComposer(null);
  const from = first.block ? first.from + 1 : first.from;
  const to = last.block ? last.to - 1 : last.to;
  const composer = wordsComposer(view, tab, from, to) ?? blockComposer(view, tab, from);
  if (!composer) return openComposer(null);
  return openComposer({ ...composer, suggestion: target.suggestId, text: takeReplyDraft(tab, target.suggestId) ?? '' });
}

/** Where a refused reply's words are, for the composer Reply on a suggestion opened; `null`: the suggestion is gone. */
function suggestionReplyPlace(composer: Composer & { suggestion: string }): SuggestionReplyPlace | null {
  const tab = composer.anchor.tab;
  const view = currentView();
  // On another tab now: the suggestion is taken to be there still (its card can be opened again).
  const there = !tab || !view || useEditor.getState().tab !== tab || suggestionRanges(view.state.doc, composer.suggestion).length > 0;
  if (!there) return null;
  return useCommentUi.getState().composer?.suggestion === composer.suggestion ? 'box' : 'card';
}

/**
 * Whether what a new thread is on went while its comment was written: why not to post it, or `null`. This page's
 * writes go first (a little while at most), so typed words are on the server before a thread names them. A tab this
 * page doesn't have open (or none yet) is not looked into: posted as it is.
 */
async function goneOnPosting(anchor: DocAnchor): Promise<string | null> {
  const client = maybeDocClient();
  if (!client) return null;
  if (!isCutOff()) await client.settledWithin();
  const open = anchor.tab ? client.openTabOf(anchor.tab) : null;
  if (!open) return null;
  // A reply on a suggestion goes with the suggestion, also when the words it was on stay.
  const suggestion = anchor.talk?.suggestion;
  if (suggestion && !proposalParts(open.binding.shadow.blocks, suggestion).length) return replyTooLate(outcomeOfSuggestion(suggestion));
  return goneTarget(anchor, open.binding.doc, open.binding.shadow);
}

/** What tells the message about to be written from the person's others that say the same. */
function sameWords(body: string): { known?: string[] } {
  const known = alreadySaying(docComments.store.getState().threads, body, myName());
  return known.length ? { known } : {};
}

/**
 * Keeps a comment or a reply to send later; answers whether it is kept. `error`: what sending it now failed with, when
 * the page had not known yet that the server can't be reached.
 */
async function keepForLater(item: Exclude<OutboxItem, { kind: 'act' }>, error?: unknown): Promise<boolean> {
  if ((error !== undefined && !isNetworkError(error)) || !(await keepWords(item, error !== undefined))) return false;
  if (error === undefined) {
    announce(WILL_POST);
    return true;
  }
  toast.add({
    title: uiText('Couldn’t reach the server'),
    description: item.kind === 'create' ? uiText('Your comment is kept and will be sent when the connection is back.') : uiText('Your reply is kept and will be sent when the connection is back.'),
  });
  return true;
}

/** Marks posted with a new thread: the annotation (with its picture) and the marks in words for the agent. */
export interface MarksToPost {
  annotation: CommentAnnotationInput;
  detail?: string;
}

/**
 * Saves the composer's thread (or another new thread's); resolves whether it was saved. `send`: "Send to agent" was
 * checked, so the comment goes out addressed to the agent (an `@agent` in front).
 */
export async function createThread(text: string, composer: Composer | null = useCommentUi.getState().composer, send = false, assign: string | null = null, marks?: MarksToPost): Promise<boolean> {
  const comments = capability();
  const typed = bodyOf(text);
  // With marks the words may be left out.
  const marked = !!marks?.annotation.marks.length;
  if (!comments || !composer || (!typed && !marked)) return false;
  // Whom the person chose in the composer: only its own comment goes there, not one posted beside it (an Ask).
  const draft = composer === useCommentUi.getState().composer ? 'new' : undefined;
  const name = agentName(draft);
  const body = send && canAskAgent() ? toAgent(typed, name).trim() : typed;
  if (refusedAsTooLong(body)) return false;
  // Started as a reply on a suggestion's card: the thread keeps which one, to say later how it went.
  const anchor = composer.suggestion ? { ...composer.anchor, talk: { suggestion: composer.suggestion } } : composer.anchor;
  // The words stay in the box: the person can copy them, and comment on other text.
  const gone = await goneOnPosting(anchor);
  if (gone) {
    toast.add({ title: uiText('Couldn’t post comment'), description: gone });
    return false;
  }
  const chosen = send && canAskAgent() && draft ? agentTargetOf(draft) : null;
  // The server can't be reached: whom it goes to is kept with it.
  const apart = isCutOff();
  const target = chosen && draft && !apart ? await applyAgentTarget(draft) : null;
  if (target === false) return false;
  const to = addressees(body, name);
  const parts = newThreadParts(typed, composer);
  const detail = [composer.detail, marked ? marks?.detail : undefined].filter((part): part is string => !!part).join('\n');
  const place = docPlace(composer.anchor, composer.quote);
  const input = {
    anchor: docComments.adapter.serialize(anchor),
    label: composer.label,
    ...(detail ? { detail } : {}),
    location: { ...composer.location, ...(place.target ? { target: place.target } : {}), ...(place.space ? { space: place.space } : {}) } as JsonRecord,
    text: body,
    ...(to.length ? { to } : {}),
    ...(assign ? { assignee: assign } : {}),
    ...(marked ? { annotation: marks!.annotation } : {}),
    key: newId(),
  };
  const same = sameWords(body);
  const open = composer.anchor.tab ? maybeDocClient()?.openTabOf(composer.anchor.tab) : null;
  const quoted = composer.anchor.kind === 'words' && open ? quotedWords(open.binding.shadow, composer.anchor.range) : null;
  const kept = async (error?: unknown): Promise<boolean> => {
    if (!(await keepForLater({ kind: 'create', input, parts, ...same, ...(quoted ? { quoted } : {}), ...(chosen ? { target: chosen } : {}) }, error))) return false;
    if (draft) dropAgentTarget(draft);
    if (useCommentUi.getState().composer === composer) setCommentUi({ composer: null });
    return true;
  };
  if (apart && (await kept())) return true;
  let thread: CommentThread;
  try {
    thread = await comments.create(input);
  } catch (error) {
    if (await kept(error)) return true;
    if (isNetworkError(error)) failed(uiText('The comment could not be saved'))(error);
    else if (composer.suggestion && refusalReason(error) === 'other') refusedSuggestionReply({ ...composer, suggestion: composer.suggestion }, text.trim(), error);
    else showRefused(uiText('The comment could not be saved'), text.trim(), 'comment', error);
    return false;
  }
  putThread(thread);
  if (useCommentUi.getState().composer === composer) setCommentUi({ composer: null });
  setActive(thread.id);
  await handOver(thread, to, false, false, parts, target);
  if (assign) announce(assignedLabel(assign, myName()));
  return true;
}

/** A reply on a suggestion the server refused: its words go back where it can find them, and the note says where. */
function refusedSuggestionReply(composer: Composer & { suggestion: string }, text: string, error: unknown): void {
  const place = suggestionReplyPlace(composer);
  const open = useCommentUi.getState().composer;
  // Its box opened again meanwhile, still empty: the words go back in.
  if (place === 'box' && open && !open.text.trim()) setCommentUi({ composer: { ...open, text } });
  if (place === 'card' && composer.anchor.tab) keepReplyDraft(composer.anchor.tab, composer.suggestion, text);
  showRefused(uiText('The reply could not be saved'), text, 'reply', error, place ? suggestionReplyAdvice(place) : replyTooLate(outcomeOfSuggestion(composer.suggestion)));
}

/** Asks the agent about the selection (a picture, words): a thread on it, sent to the agent. False when it could not go. */
export async function askAgentOnSelection(text: string): Promise<boolean> {
  const composer = selectionComposer();
  if (!composer || typeof composer === 'string' || !canAskAgent()) return false;
  showMargin();
  return createThread(text, composer, true);
}

/** Reacts to the selection: a thread whose only message is the emoji. */
export async function reactOnSelection(emoji: string): Promise<boolean> {
  const composer = selectionComposer();
  if (!composer || typeof composer === 'string') {
    if (composer !== undefined) openComposer(composer);
    return false;
  }
  showMargin();
  return createThread(emoji, composer);
}

/**
 * Saves a reply. A checked "Send to agent" addresses it to the agent, including when the box started checked.
 * An unchecked reply stays with people. If the caller omits the choice, judge.ts decides where it goes.
 */
export async function reply(threadId: string, text: string, send?: boolean, assign: string | null = null): Promise<boolean> {
  const comments = capability();
  const typed = bodyOf(text);
  const draft = `reply:${threadId}`;
  // Without words the thread goes as it is to the session chosen for it.
  if (!typed && send && agentTargetOf(draft)) return docComments.reply(threadId, '', { send });
  if (!comments || !typed) return false;
  const name = agentName(send === true ? draft : undefined);
  const body = send === true && canAskAgent() ? toAgent(typed, name) : typed;
  if (refusedAsTooLong(body)) return false;
  const chosen = send === true && canAskAgent() ? agentTargetOf(draft) : null;
  const apart = isCutOff();
  const target = chosen && !apart ? await applyAgentTarget(draft) : null;
  if (target === false) return false;
  const quiet = send === false;
  const to = addressees(body, name);
  const parts = sendParts(typed);
  const key = newId();
  const same = sameWords(body);
  const sent = () =>
    docComments.store.setState(state => {
      const { [threadId]: _sent, ...replies } = state.replies;
      return { replies };
    });
  const kept = async (error?: unknown): Promise<boolean> => {
    const item = { kind: 'reply' as const, threadId, text: body, key, parts, ...same, ...(to.length ? { to } : {}), ...(assign ? { assignee: assign } : {}), ...(quiet ? { quiet } : {}), ...(chosen ? { target: chosen } : {}) };
    if (!(await keepForLater(item, error))) return false;
    dropAgentTarget(draft);
    sent();
    return true;
  };
  if (apart && (await kept())) return true;
  let posted: CommentThread;
  try {
    posted = await comments.reply(threadId, body, replyOptions(to, assign, key));
  } catch (error) {
    if (await kept(error)) return true;
    if (isNetworkError(error)) failed(uiText('The reply could not be saved'))(error);
    else showRefused(uiText('The reply could not be saved'), text.trim(), 'reply', error);
    return false;
  }
  putThread(posted);
  sent();
  const thread = await openForReply(comments, posted, { to, quiet, parts, ...(chosen ? { target: chosen } : {}) });
  if (thread) await handOver(thread, to, false, quiet, parts, target);
  if (assign) announce(assignedLabel(assign, myName()));
  return true;
}

/**
 * Assigns the thread to `name` (`null`: to nobody) with a reply that says so and names them. It stays with people: the
 * agent reads it with the thread, and is not handed the thread for it.
 */
export async function assignThread(thread: CommentThread, name: string | null): Promise<boolean> {
  const comments = capability();
  const current = assigneeOf(thread);
  if (!comments || name === current) return false;
  if (isCutOff()) {
    toast.add({ title: NEEDS_CONNECTION, type: 'info' });
    return false;
  }
  try {
    putThread(await comments.reply(thread.id, assignText(name, current), name === null ? { assignee: null } : { to: [name], assignee: name }));
    announce(name === null ? uiText('Comment unassigned') : assignedLabel(name, myName()));
    return true;
  } catch (error) {
    failed(uiText('Couldn’t change who this comment is assigned to. Reload the page and try again.'))(error);
    return false;
  }
}

/** Does something to a thread, or keeps it for when the server can be reached again; answers whether either went. */
async function actOn(threadId: string, act: ThreadAct, title: string, run: (comments: NonNullable<ReturnType<typeof capability>>) => Promise<void>, text = ''): Promise<boolean> {
  const comments = capability();
  const thread = threadById(threadId);
  if (!comments || !thread) return false;
  if (isCutOff() && (await keepAct(thread, act, text))) return true;
  try {
    await run(comments);
    return true;
  } catch (error) {
    if (isNetworkError(error) && (await keepAct(thread, act, text))) return true;
    failed(title)(error);
    return false;
  }
}

export async function editMessage(threadId: string, messageId: string, text: string): Promise<boolean> {
  const body = bodyOf(text);
  if (!body || refusedAsTooLong(body)) return false;
  const to = addressees(body);
  const was = threadById(threadId)?.messages.find(message => message.id === messageId)?.text ?? '';
  let sent: CommentThread | null = null;
  const went = await actOn(
    threadId,
    { does: 'edit', message: messageId, was, ...(to.length ? { to } : {}) },
    uiText('The comment could not be changed'),
    async comments => putThread((sent = await comments.edit(threadId, messageId, body, to.length ? { to } : undefined))),
    body,
  );
  if (!went) return false;
  setCommentUi({ editing: null });
  if (sent && isNewest(sent, messageId)) await handOver(sent, to, true);
  return true;
}

const isNewest = (thread: CommentThread, message: string): boolean => thread.messages.at(-1)?.id === message;

/** Adds the viewer's reaction to a message, or takes it back. */
export async function toggleReaction(threadId: string, messageId: string, emoji: string): Promise<void> {
  const message = threadById(threadId)?.messages.find(item => item.id === messageId);
  if (!message || !canComment()) return;
  const mine = message.reactions?.some(reaction => reaction.emoji === emoji && reactedByMe(reaction, myName())) ?? false;
  await actOn(threadId, { does: 'react', message: messageId, emoji, on: !mine }, uiText('The reaction could not be saved'), async comments => putThread(await comments.react(threadId, messageId, emoji, !mine)));
}

/** Deletes a whole thread (`messageId` left out) or one of its messages. */
export async function remove(threadId: string, messageId?: string): Promise<void> {
  const thread = threadById(threadId);
  if (!thread || !docComments.canRemove(thread)) return;
  await actOn(threadId, { does: 'delete', ...(messageId ? { message: messageId } : {}), seen: seenWith(thread, messageId) }, uiText('The comment could not be deleted'), async comments => {
    await comments.remove(threadId, messageId);
    if (!messageId) {
      docComments.store.setState(state => ({ threads: state.threads.filter(thread => thread.id !== threadId), active: state.active === threadId ? null : state.active }));
      return;
    }
    const thread = threadById(threadId);
    if (thread) putThread({ ...thread, messages: thread.messages.filter(message => message.id !== messageId) });
  });
}

export async function resolve(threadId: string, resolved: boolean): Promise<void> {
  const thread = threadById(threadId);
  if (!thread || !docComments.canResolve(thread) || (thread.status === 'resolved') === resolved) return;
  const act: ThreadAct = { does: 'resolve', resolved, seen: thread.messages.map(message => message.id) };
  const title = resolved ? uiText('Couldn’t resolve the comment thread. Try again.') : uiText('Couldn’t reopen the comment thread. Try again.');
  const show = (status: CommentThread['status']) => {
    const now = threadById(threadId);
    if (now) putThread({ ...now, status });
  };
  const { active, showResolved } = docComments.store.getState();
  const closes = resolved && active === threadId && !showResolved;
  show(resolved ? 'resolved' : 'open');
  if (closes) setActive(null);
  if (await actOn(threadId, act, title, async comments => putThread(await comments.setResolved(threadId, resolved)))) return;
  show(thread.status);
  if (closes && docComments.store.getState().active === null && !useCommentUi.getState().composer) setActive(threadId);
}

/**
 * A press on a reaction made on words: the viewer's own reaction is taken back (the thread goes, or is resolved when
 * they may not delete it, and stays while others joined in); anyone else's is joined or left.
 */
export async function pressReactionThread(thread: CommentThread): Promise<void> {
  const root = thread.messages[0];
  if (!root || !canComment()) return;
  const emoji = root.text.trim();
  if (!isOwn(root.author, myName())) return toggleReaction(thread.id, root.id, emoji);
  const others = root.reactions?.find(reaction => reaction.emoji === emoji)?.authors.some(author => !isOwn(author, myName())) ?? false;
  if (others) {
    toast.add({ title: uiText('Others reacted too, so this stays. Resolve the thread to clear it.') });
    return;
  }
  if (docComments.canRemove(thread)) await remove(thread.id);
  else await resolve(thread.id, true);
}

export async function copyLink(thread: CommentThread): Promise<void> {
  const tab = docComments.anchorOf(thread).tab;
  try {
    await writeText(commentLink(docLinkBase().href, thread.id, tab));
    toast.add({ title: uiText('Link copied'), type: 'success' });
  } catch (error) {
    toast.add({ title: linkNotCopied(error), type: 'error' });
  }
}

/** Takes a thread off one of its places: the words it was pasted onto, or its first words. */
export async function removePlace(thread: CommentThread, place: string | null): Promise<void> {
  const anchor = docComments.anchorOf(thread);
  const next = withoutPlace(anchor, place);
  if (next === anchor) return;
  if (!(await docComments.move(thread.id, next, { failed: () => {} }))) {
    toast.add({ title: uiText('Couldn’t remove the comment from these words. Try again.'), type: 'error' });
    return;
  }
  setCommentUi({ activePlace: null });
  toast.add({ title: uiText('Comment removed from these words') });
}

const NOT_COPIED = 'comment-not-copied';
const NOT_MOVED = 'comment-did-not-move';

/** Pasted words came without a thread their words carried: copied ones say so, cut ones offer the thread. */
export function sayCommentKeptOff(id: string, cut: boolean): void {
  if (!cut) {
    toast.close(NOT_COPIED);
    toast.add({ id: NOT_COPIED, title: uiText('A comment wasn’t copied with the text') });
    return;
  }
  toast.close(NOT_MOVED);
  toast.add({
    id: NOT_MOVED,
    title: uiText('A comment didn’t move with the text'),
    actionProps: {
      children: uiText('Open comment'),
      onClick: () => {
        const thread = threadById(id);
        if (!thread) return;
        setDocs({ comments: 'all' });
        void revealThread(thread);
      },
    },
  });
}

/** Closes the composer before it came up: a reply it opened with is set aside. */
export function giveUpComposer(): void {
  setComposerAside();
  cancelComposer();
}

/** Drops the composer's thread. */
export function cancelComposer(): void {
  dropAgentTarget('new');
  setCommentUi({ composer: null });
  if (docComments.store.getState().active === NEW_THREAD) docComments.store.getState().setActive(null);
}
