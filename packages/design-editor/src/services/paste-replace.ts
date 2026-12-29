/**
 * Paste to replace: what was copied here goes over the selection at once; anything else waits for the next system
 * paste, which only a key press can send.
 */

import { decodeEntities, elementChildren, elementAtPath, elementPath, elementSource, parseTemplate, resolveElement, type TemplateModel } from '@openartifactsai/dc';
import { isLockedObject, type CanvasNote } from '@openartifactsai/design-core';
import { toast } from '@openartifactsai/ui';
import { modKey } from '@openartifactsai/editor-kit';
import { uiText } from '../i18n/locale.ts';
import { systemPayload } from '../lib/board-paste.ts';
import type { ClipboardPayload, ElementsPayload } from '../lib/clipboard-data.ts';
import { sanitizeHtml } from '../lib/sanitize.ts';
import { pasteVerdict } from '../lib/host-paste.ts';
import { isElementLocked } from '../lib/locks.ts';
import type { Address } from '../lib/ops.ts';
import { holdsWords, planReplacement, replaceRoots, type Drawn } from '../lib/paste-replace.ts';
import { clipboardPictureDescription, pictureDescription } from '../lib/paste-words.ts';
import { cleanAlt, pastedImageAlt, refitCss } from '../lib/replace-picture.ts';
import {
  CANNOT_REPLACE,
  createPasteWait,
  isTouchDevice,
  lonePicture,
  NEEDS_TARGET,
  replaceDisabledReason,
  replaceOffered,
  replacePrompt,
  replaceTarget,
  unusablePicture,
  UPLOAD_FAILED,
  type ReplaceTarget,
} from '../lib/replace-gate.ts';
import { MEDIA_UNDO, MEDIA_MESSAGES } from '../lib/video-settings.ts';
import { useDocument } from '../state/document.ts';
import { useView, type Selection } from '../state/view.ts';
import { templateOf } from './agent.ts';
import { announce } from './announce.ts';
import { claimNextPaste, markupFor, ownCopy, receiveCopy, textMarkup, type PasteData } from './clipboard.ts';
import { fromAnotherTab } from './clipboard-images.ts';
import { edit, viewportCenter } from './commands.ts';
import { boardApi, frameOf } from './frames.ts';
import { imageFile } from './image-file.ts';
import { describeImage, placeImages } from './images.ts';
import { refuseLocked } from './locks.ts';
import { measureSlot } from './picture-slots.ts';
import { maybeSession } from './session.ts';
import { settle } from './sync.ts';
import { patchNote } from './video-note.ts';

/** What stands in for the selection. */
type Source =
  | { kind: 'file'; file: File; alt?: string }
  | { kind: 'picture'; src: string; alt?: string }
  | { kind: 'markup'; markup: string; helmet?: string; board?: string };

const say = (title: string): void => {
  toast.add({ title });
  announce(title);
};

const currentTarget = (elementsOnly = false): ReplaceTarget | null => replaceTarget(useView.getState().selection, useDocument.getState().canvas.notes, elementsOnly);

const busy = (): boolean => useDocument.getState().gesture !== null || useView.getState().textEdit !== null;

function isLocked(target: ReplaceTarget): boolean {
  const { canvas, boards } = useDocument.getState();
  if (target.kind === 'picture') return isLockedObject(canvas.notes[target.note]);
  if (isLockedObject(canvas.boards[target.board])) return true;
  const source = boards[target.board]?.source;
  if (!source) return false;
  return replaceRoots(templateOf(source), target.tids).some(isElementLocked);
}

/** Whether the selection holds words, where ⇧⌘R aligns them right and not this. */
export function selectionHoldsWords(selection: Selection = useView.getState().selection): boolean {
  if (selection.kind !== 'elements') return false;
  const source = useDocument.getState().boards[selection.board]?.source;
  return Boolean(source) && holdsWords(templateOf(source!), selection.items.map((item) => item.tid));
}

const touchDevice = (): boolean => isTouchDevice({ matchMedia: (query) => window.matchMedia(query), maxTouchPoints: navigator.maxTouchPoints });

/** The context menu's row for the selection, or `null` when it has none. */
export function replaceMenuRow(viewOnly: string): { reason: string | null; shortcut: boolean } | null {
  const { selection } = useView.getState();
  const target = currentTarget();
  const own = ownCopy();
  if (!target || !replaceOffered(own, target.kind === 'picture')) return null;
  return {
    reason: replaceDisabledReason({ readOnly: useDocument.getState().readOnly, viewOnly, locked: isLocked(target), touch: touchDevice(), own: own !== null }),
    shortcut: !selectionHoldsWords(selection),
  };
}

/* ------------------------------- the sources ------------------------------ */

/** The lone `<img>` of a piece of markup. */
function loneImage(markup: string): { src: string; alt?: string } | null {
  const tops = elementChildren(parseTemplate(markup.trim()).nodes);
  const [only] = tops;
  const src = only?.tag === 'img' ? only.attrs.find((attr) => attr.name.toLowerCase() === 'src')?.value : null;
  if (tops.length !== 1 || !src) return null;
  return { src, alt: only!.attrs.find((attr) => attr.name.toLowerCase() === 'alt')?.value ?? undefined };
}

function fromPayload(payload: ClipboardPayload, target: ReplaceTarget): Source | null {
  const picture = lonePicture(payload);
  if (picture) return { kind: 'picture', src: picture.src, alt: pastedImageAlt(picture.alt) };
  if (payload.kind !== 'elements') return null;
  const board = target.kind === 'elements' ? target.board : (payload as ElementsPayload).board;
  const { html, helmet } = markupFor(payload, board);
  return { kind: 'markup', markup: html, helmet, board: payload.board };
}

/** The source a system paste carries, or `null` when nothing in it can replace. */
async function fromData(data: PasteData, target: ReplaceTarget): Promise<Source | null> {
  const images = data.files.filter((file) => file.type.startsWith('image/'));
  if (images.length === 1) {
    const file = images[0]!;
    const description = clipboardPictureDescription(data.html, data.text);
    const fallback = data.text.trim() === file.name ? '' : data.text;
    return { kind: 'file', file, alt: pastedImageAlt(description, fallback) };
  }
  if (data.files.length) return null;
  const payload = systemPayload(data.html);
  if (payload) {
    const copy = fromAnotherTab(payload) ? await receiveCopy(payload) : payload;
    return copy ? fromPayload(copy, target) : null;
  }
  if (target.kind === 'elements' && /<table[\s>]/i.test(data.html)) {
    const markup = sanitizeHtml(data.html);
    const roots = elementChildren(parseTemplate(markup).nodes);
    if (roots.length === 1 && roots[0]?.tag === 'table') return { kind: 'markup', markup };
  }
  const verdict = pasteVerdict({ html: data.html, text: data.text });
  if (verdict?.kind === 'pictures') {
    const [only, ...more] = verdict.pictures;
    return only && !more.length ? { kind: 'file', alt: pastedImageAlt(pictureDescription(decodeEntities(only.alt)), data.text), file: new File([only.bytes as BlobPart], only.name, { type: only.type }) } : null;
  }
  return data.text.trim() ? { kind: 'markup', markup: textMarkup(data.text) } : null;
}

/* -------------------------------- replacing ------------------------------- */

const TID_ATTRIBUTE = 'data-dc-tpl';

/** The latest replacement asked for on each target: a slower earlier one is dropped. */
const latest = new Map<string, number>();
let asked = 0;

const keyOf = (target: ReplaceTarget): string => (target.kind === 'picture' ? target.note : `${target.board} ${[...target.tids].sort((a, b) => a - b).join()}`);

/** Uploads a pasted picture, saying why when it can't be used. */
async function uploaded(file: File): Promise<string | null> {
  const assets = maybeSession()?.assets;
  if (!assets) {
    say(uiText('This host does not accept uploads.'));
    return null;
  }
  let prepared: File;
  try {
    prepared = (await imageFile(file)).file;
  } catch (error) {
    say(unusablePicture(error instanceof Error ? error.message : String(error)));
    return null;
  }
  try {
    return (await assets.upload(prepared, { name: prepared.name })).url;
  } catch {
    toast.add({ title: UPLOAD_FAILED, type: 'error' });
    announce(UPLOAD_FAILED);
    return null;
  }
}

const imageTag = (src: string, alt: string | undefined): string => {
  const quote = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<img src="${quote(src)}"${alt ? ` alt="${quote(alt)}"` : ''}>`;
};

export function drawnIn(board: string, model: TemplateModel) {
  const api = boardApi(board);
  return (element: Parameters<typeof replaceRoots>[0]['elements'][number]): Drawn | null => {
    const tid = model.tidOf.get(element)!;
    const info = api?.inspect(tid);
    if (!info) return null;
    const picture = element.tag === 'img' ? frameOf(board)?.contentDocument?.querySelector<HTMLImageElement>(`[${TID_ATTRIBUTE}="${tid}"]`) : null;
    const natural = picture ? { width: picture.naturalWidth, height: picture.naturalHeight } : undefined;
    return { computed: info.computed, width: info.rect.width, height: info.rect.height, natural };
  };
}

/** The same elements as when the replacement was asked for, or `null` when any is gone or changed. */
function stillThere(board: string, marks: readonly { address: Address; source: string }[]): { model: TemplateModel; tids: number[] } | null {
  const source = useDocument.getState().boards[board]?.source;
  if (!source) return null;
  const model = templateOf(source);
  const tids = marks.map(({ address, source: was }) => {
    const element = resolveElement(model, address.tid, address.path);
    return element && elementSource(model, element) === was && !isElementLocked(element) ? address.tid : null;
  });
  return tids.every((tid) => tid !== null) ? { model, tids } : null;
}

function select(board: string, paths: readonly number[][]): void {
  const source = useDocument.getState().boards[board]?.source;
  if (!source) return;
  const model = templateOf(source);
  const items = paths.flatMap((path) => {
    const element = elementAtPath(model, path);
    return element ? [{ tid: model.tidOf.get(element)!, path, instance: 0 }] : [];
  });
  if (items.length) useView.getState().select({ kind: 'elements', board, items });
}

async function replaceElements(target: Extract<ReplaceTarget, { kind: 'elements' }>, source: Source): Promise<void> {
  const at = useDocument.getState().boards[target.board]?.source;
  if (!at) return;
  const before = templateOf(at);
  const marks = replaceRoots(before, target.tids).map((element) => ({
    address: { tid: before.tidOf.get(element)!, path: elementPath(before, element) },
    source: elementSource(before, element),
  }));
  const chosen = JSON.stringify(useView.getState().selection);
  const key = keyOf(target);
  const turn = ++asked;
  latest.set(key, turn);

  let markup: string;
  let helmet: string | undefined;
  if (source.kind === 'file') {
    const src = await uploaded(source.file);
    if (!src) return;
    await settle();
    if (latest.get(key) !== turn) return;
    markup = imageTag(src, source.alt);
  } else if (source.kind === 'picture') markup = imageTag(source.src, source.alt);
  else ({ markup, helmet } = source);

  if (useDocument.getState().readOnly) return;
  const now = stillThere(target.board, marks);
  if (!now) {
    // The elements went while the picture uploaded: it still arrives, as an ordinary paste.
    if (source.kind === 'file') await placeImages([describeImage(source.file, source.alt)], viewportCenter(), target.board);
    else say(CANNOT_REPLACE);
    return;
  }
  const api = boardApi(target.board);
  const plan = planReplacement({
    model: now.model,
    tids: now.tids,
    markup,
    drawn: drawnIn(target.board, now.model),
    slot: (element) => measureSlot(target.board, now.model.tidOf.get(element)!, element),
  });
  if (!plan || !api) {
    if (source.kind === 'file') await placeImages([describeImage(source.file, source.alt)], viewportCenter(), target.board);
    else say(CANNOT_REPLACE);
    return;
  }
  // Words or a picture go inside a selected element, which stays the selection.
  const roots = replaceRoots(now.model, now.tids).map((element) => elementPath(now.model, element));
  const edits = plan.map(({ element, html }) => ({ target: { tid: now.model.tidOf.get(element)!, path: elementPath(now.model, element) }, html }));
  // A selection made while the picture uploaded stays.
  const keepSelected = JSON.stringify(useView.getState().selection) === chosen;
  if (!edit(target.board, { kind: 'replace', edits, helmet })) return;
  if (keepSelected) select(target.board, roots);
  announce(uiText('Selection replaced'));
}

async function replacePicture(id: string, source: Source): Promise<void> {
  const before = useDocument.getState().canvas.notes[id];
  if (!before) return;
  const key = keyOf({ kind: 'picture', note: id });
  const turn = ++asked;
  latest.set(key, turn);
  let picture: { src: string; alt?: string } | null;
  if (source.kind === 'file') {
    const src = await uploaded(source.file);
    if (!src) return;
    await settle();
    if (latest.get(key) !== turn) return;
    picture = { src, alt: source.alt };
  } else if (source.kind === 'picture') picture = source;
  else {
    const found = loneImage(source.markup);
    picture = found && { src: found.src, alt: pastedImageAlt(found.alt) };
  }
  if (!picture || /[{}<]/.test(picture.src)) return say(CANNOT_REPLACE);
  const note: CanvasNote | undefined = useDocument.getState().canvas.notes[id];
  if (useDocument.getState().readOnly) return;
  if (!note || note.src !== before.src || isLockedObject(note)) return say(CANNOT_REPLACE);
  if (note.src === picture.src) return;
  const renamed = picture.alt || cleanAlt(note.alt) === undefined;
  patchNote(id, { src: picture.src, crop: undefined, cutout: undefined, css: refitCss(note), ...(renamed ? { alt: picture.alt } : {}) }, MEDIA_UNDO.picture);
  announce(MEDIA_MESSAGES.pictureReplaced);
}

async function replaceWith(target: ReplaceTarget, source: Source | null): Promise<void> {
  if (!source) return say(CANNOT_REPLACE);
  if (target.kind === 'picture') await replacePicture(target.note, source);
  else await replaceElements(target, source);
}

/* --------------------------------- waiting -------------------------------- */

/** Takes down the note when the selection, page or mode it was about is gone. */
function promptNote(): () => void {
  const shortcut = `${modKey()}V`;
  const title = replacePrompt(shortcut);
  const id = toast.add({ title, timeout: 0 });
  announce(title);
  const chosen = () => JSON.stringify([useView.getState().selection, useView.getState().page]);
  const was = chosen();
  const stopView = useView.subscribe(() => {
    if (chosen() !== was || useView.getState().textEdit !== null) wait.cancel();
  });
  const stopDocument = useDocument.subscribe((state) => {
    if (state.readOnly) wait.cancel();
  });
  claimNextPaste(landReplacement);
  // The paste has to reach the editor, not an artboard's frame.
  const focus = setTimeout(() => {
    if (document.activeElement instanceof HTMLIFrameElement) document.activeElement.blur();
    window.focus();
  });
  return () => {
    clearTimeout(focus);
    stopView();
    stopDocument();
    claimNextPaste(null);
    toast.close(id);
  };
}

const wait = createPasteWait(promptNote);

export const cancelPasteWait = (): void => void wait.cancel();

/**
 * The paste the note was waiting for. False when it is not the replacement after all (no target any more, or the
 * editor is busy), so it goes where a paste ordinarily would.
 */
function landReplacement(data: PasteData | null): boolean {
  if (!wait.take() || !data) return false;
  const target = currentTarget();
  if (!target || busy() || useDocument.getState().readOnly) return false;
  if (isLocked(target)) refuseLocked();
  else void fromData(data, target).then((source) => replaceWith(target, source));
  return true;
}

/** Replaces the selection with what was copied (⇧⌘R and the context menu). */
export function pasteToReplace(): void {
  if (useDocument.getState().readOnly || busy()) return;
  const target = currentTarget();
  if (!target) return say(NEEDS_TARGET);
  if (isLocked(target)) return refuseLocked();
  const own = ownCopy();
  if (own) void replaceWith(target, fromPayload(own, target));
  else wait.start();
}
