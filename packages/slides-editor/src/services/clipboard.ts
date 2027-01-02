/**
 * Copy, cut and paste of slides and elements.
 *
 * What is copied travels as slide HTML (the file format itself), so a paste
 * into another deck re-compiles and re-validates it. The system clipboard
 * gets `text/html` carrying the payload in a `data-open-artifacts-clipboard` attribute
 * plus plain text; a copy kept in memory covers browsers that drop custom
 * HTML. Pasting files places pictures and clips; pasting a video link adds
 * the clip; other text becomes a text box.
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import {
  buildTableSpanGrid,
  compileSlide,
  LIMITS,
  newTextBox,
  nodeAt,
  pinnedRectOf,
  plainRuns,
  pxValue,
  pinNode,
  tableColumns,
  serializeNode,
  serializeSlide,
  unlockedCopy,
  type DeckFace,
  type Diagnostic,
  type NodePath,
  type Slide,
  type SlideNode,
} from '@openartifactsai/slides-core';
import { toast } from '@openartifactsai/ui';
import { announce } from '@openartifactsai/editor-kit';
import { cellsOfPaste, type PastedCells } from '../lib/cell-paste.ts';
import { linesMarkup, linesOfNode, keepSpaces, readyToCopy, type CopiedWords } from '../lib/copy-words.ts';
import { cleanForeign, holdsUploadedClip } from '../lib/foreign-paste.ts';
import { packPictures, readStills, unpackPictures } from '../lib/frame-picture.ts';
import type { Size } from '../lib/free-spot.ts';
import { linesAsText, lineText } from '../lib/paste-lines.ts';
import { nodeOfLines, partsOfPaste, stackOfParts } from '../lib/paste-parts.ts';
import { wordsOfPaste } from '../lib/paste-words.ts';
import { copyMarkup, copyText, pastedTable } from '../lib/table-paste.ts';
import { dropRepeats } from '../lib/held-key.ts';
import { isLeftBehind, keptIn, keptInSlide, withoutStrangeContent } from '../lib/kept-content.ts';
import { closeOpenMenu, menuAnchor } from '../lib/open-menu.ts';
import { hasModalDialog, hasOpenOverlay } from '../lib/open-overlay.ts';
import { onOtherCopies } from '../lib/other-copies.ts';
import { cleanPaste, pasteNote } from '../lib/paste-clean.ts';
import { placePasted } from '../lib/paste-place.ts';
import { tableTooLargeWords, tooLargeWords } from '../lib/paste-room.ts';
import { pastedFileAlt } from '../lib/pasted-alt.ts';
import { pictureSources } from '../lib/shown-pictures.ts';
import { flatGround, readableHere, readSizes } from '../lib/source-look.ts';
import { copyLines, lineWords } from '../lib/table-lines.ts';
import { touchClipboardCommand } from '../lib/touch-clipboard.ts';
import { picturesInDrawing } from '../render/drawn-picture.ts';
import { useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { placeFiles, insertVideoLink, linkedClip } from './assets.ts';
import { clipboardRegion, leaveSlideList } from './clipboard-region.ts';
import { cannotPaste, deckTooFull, unreadable } from './deck-room.ts';
import { frameStill, storedStill, storeStills } from './frame-pictures.ts';
import { freeRect } from './free-place.ts';
import { pastedCard, pastedCardAddress, pasteCard } from './linked-artifacts.ts';
import { pasteFillsSelection, refuseReplacement, replaceLater, replaceSelection, takeReplaceWait } from './paste-replace.ts';
import { fontsToCopy, withPastedFonts } from './paste-fonts.ts';
import { addPicture, pictureOfObjects, pictureOfSlide, type CopiedPicture } from './picture-copy.ts';
import { resolveSrc } from './session.ts';
import { drawnRect } from './stage-measure.ts';
import { addedTextColor, canChange, cellRoomRefusal, centeredRect, currentSlide, deleteSelection, deleteSlides, deleteTableLines, editableEntry, insertPinned, insertSlides, pasteFromCell, pickedLines, refuse, selectedPaths, selectionLockRefusal, targetSlides } from './commands.ts';

export { clipboardRegion, setClipboardRegion, type ClipboardRegion } from './clipboard-region.ts';

/** What the clipboard carries. `home`: the deck the copy came from (absent in copies made before it was recorded). */
type Payload =
  | { openArtifacts: 'slides'; v: 1; kind: 'slides'; slides: string[]; home?: string; faces?: DeckFace[] }
  | {
      openArtifacts: 'slides';
      v: 1;
      kind: 'elements';
      from: string;
      nodes: string[];
      home?: string;
      faces?: DeckFace[];
      /** How large each was drawn, for one taken out of a layout. */
      sizes?: (Size | null)[];
      /** The colour they stood on. */
      ground?: string;
      /** The pictures of the code frames among them. */
      stills?: string[];
    }
  /** Words out of a text; `closed` when the selection went past the end of its last line. */
  | { openArtifacts: 'slides'; v: 1; kind: 'words'; nodes: string[]; closed?: true; home?: string };

/** A copy as it goes onto the clipboard. */
interface Copied {
  payload: Payload;
  text: string;
  markup?: string;
  picture?: CopiedPicture;
  /** The picked rows or columns it holds, when it is not the whole selection. */
  lines?: NonNullable<ReturnType<typeof pickedLines>>;
}

const VIDEO_LEFT_OUT = uiText('The video was left out: a video can\u2019t be copied to another presentation.');
const IMAGES_LEFT_OUT = uiText('Images stored in another presentation were left out. Add them here again.');
const UNSHOWN_LEFT_OUT = uiText('Content that can\u2019t be shown was left out.');
const PASTED_ONTO_SLIDE = uiText('Pasted onto the slide');

/** This deck, as a copy records where it came from. */
const home = (): string => location.origin + location.pathname;

const isForeign = (payload: Payload): boolean => payload.home !== undefined && payload.home !== home();

/** Says so when pictures pasted from another deck cannot be shown here. */
function reportMissingPictures(nodes: readonly SlideNode[]): void {
  const sources = pictureSources(nodes);
  if (sources.length === 0) return;
  const shows = (address: string): Promise<boolean> =>
    new Promise((resolve) => {
      const probe = new Image();
      probe.onload = () => resolve(true);
      probe.onerror = () => resolve(false);
      probe.src = address;
    });
  void Promise.all(
    sources.map(async (src) => {
      const address = resolveSrc(src);
      if (!(await shows(address))) return false;
      return !(await Promise.all((await picturesInDrawing(src, address)).map(shows))).includes(false);
    }),
  ).then((shown) => {
    if (shown.includes(false)) toast.add({ title: IMAGES_LEFT_OUT });
  });
}

/**
 * Where a paste onto a slide goes in the grid: the one selected slide (said
 * after the paste). With none or several selected it is refused.
 */
function gridTarget(): 'here' | 'grid' | null {
  const view = useView.getState();
  if (view.mode !== 'grid') return 'here';
  const selected = targetSlides();
  if (view.slideSelection.length !== 1 || selected.length !== 1) {
    toast.add({ title: view.slideSelection.length === 0 ? uiText('Select a slide to insert onto it') : uiText('Select one slide to insert onto it') });
    return null;
  }
  if (view.current !== selected[0]) view.showSlide(selected[0]!, { keepSelection: true });
  return 'grid';
}

let memory: Payload | null = null;
/** The plain text {@link memory} was copied with: a paste that lost its HTML is matched by it. */
let memoryText = '';
/** What a slide's menu copies, for the copy event it raises. */
let menuCopy: Copied | null = null;
/** What this page copied without showing it. A paste may bring that back, but nothing else like it. */
const copiedUnseen = new Set<string>();

const rememberUnseen = (parts: readonly string[]): void => parts.forEach((part) => copiedUnseen.add(part));

/**
 * The clipboard's attribute and payload key before the rename: a copy made in an editor from then (a tab left open
 * across the update) still pastes.
 */
const LEGACY_CLIPBOARD = { attribute: 'data-open-artifact-clipboard', key: 'openArtifact' } as const;

const escapeAttr = (text: string): string => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** A copy of these slides; one slide brings its picture along. */
function slidesCopy(ids: readonly string[]): Copied | null {
  const deck = useDeck.getState();
  const slides = ids
    .map((id) => deck.slides[id])
    .filter((entry) => entry && !entry.held)
    .map((entry) => entry!.slide);
  if (slides.length === 0) return null;
  rememberUnseen(slides.flatMap(keptInSlide));
  return {
    payload: { openArtifacts: 'slides', v: 1, kind: 'slides', slides: slides.map((s) => serializeSlide(s)), home: home(), ...fontsToCopy(slides) },
    text: slides.map((s) => s.id).join('\n'),
    picture: slides.length === 1 ? pictureOfSlide(slides[0]!) : undefined,
  };
}

function drawnSize(slide: Slide, path: NodePath): Size | null {
  const rect = drawnRect(slide, path);
  return rect && { w: rect.w, h: rect.h };
}

const elementsPayload = (slide: Slide, nodes: readonly SlideNode[]): Extract<Payload, { kind: 'elements' }> => ({
  openArtifacts: 'slides',
  v: 1,
  kind: 'elements',
  from: slide.id,
  nodes: nodes.map((node) => serializeNode(unlockedCopy(node))),
  home: home(),
  ...fontsToCopy(nodes),
});

/** Builds the payload of the current selection. */
function currentPayload(): Copied | null {
  if (clipboardRegion() === 'slides') return slidesCopy(targetSlides());
  const slide = currentSlide();
  const paths = selectedPaths().filter((p, _, all) => !all.some((q) => q.length < p.length && q.every((n, i) => p[i] === n)));
  if (!slide || paths.length === 0) return null;
  const lines = pickedLines();
  const part = lines && copyLines(lines.table, lines.axis, lines.lines, slide.dir === 'rtl');
  if (part) {
    rememberUnseen(keptIn([part.table]));
    return { payload: elementsPayload(slide, [part.table]), text: part.text, markup: part.markup, lines };
  }
  const nodes = paths.map((p) => nodeAt(slide, p)).filter((n): n is SlideNode => Boolean(n));
  const sent = packPictures(nodes, (node) => frameStill(slide.id, node));
  void storeStills(sent.stills);
  rememberUnseen(keptIn(nodes));
  return {
    payload: {
      ...elementsPayload(slide, sent.nodes),
      sizes: paths.map((path) => drawnSize(slide, path)),
      ground: flatGround(slide),
      ...(sent.stills.length ? { stills: sent.stills } : {}),
    },
    text: nodes.map(copyText).filter(Boolean).join('\n'),
    markup: copyMarkup(nodes, slide.dir === 'rtl') || undefined,
    picture: pictureOfObjects(slide, paths),
  };
}

/** Writes the payload into a clipboard event; its picture follows when it is drawn. */
function write(event: ClipboardEvent, payload: Payload, text: string, markup?: string, picture?: CopiedPicture): void {
  memory = payload;
  memoryText = text;
  if (!event.clipboardData) return;
  const carried = `data-open-artifacts-clipboard="${escapeAttr(JSON.stringify(payload))}"`;
  event.clipboardData.setData('text/plain', text);
  event.clipboardData.setData('text/html', `<div ${carried}>${markup ?? escapeAttr(text)}</div>`);
  event.preventDefault();
  if (picture) addPicture(picture, { text, markup: (src) => `<img ${carried} alt="${escapeAttr(text)}" src="${src}">`, isLatest: () => memory === payload });
}

/** Puts words selected in a text on the clipboard. False when there are none, or too many: the browser copies them. */
export function copyWords(event: ClipboardEvent, { lines, closed }: CopiedWords): boolean {
  const node = lines.some((line) => lineText(line) !== '') ? nodeOfLines(lines, { headings: true }) : undefined;
  if (!node) return false;
  const words = readyToCopy(lines);
  const only = words.length === 1 && !words[0]!.list ? [{ runs: words[0]!.runs }] : words;
  write(event, { openArtifacts: 'slides', v: 1, kind: 'words', nodes: [serializeNode(node)], ...(closed && { closed }), home: home() }, linesAsText(only), keepSpaces(linesMarkup(only)));
  return true;
}

/** The words of `html` when they were copied out of a text, counted anew where they go. */
export function copiedWords(html: string): CopiedWords | undefined {
  const payload = readPayload(html);
  if (payload?.kind !== 'words' || !Array.isArray(payload.nodes)) return undefined;
  const lines = compileNodes(payload.nodes).flatMap((node) => linesOfNode(node) ?? []).map(({ number: _counted, ...line }) => line);
  return lines.length > 0 ? { lines, closed: payload.closed === true } : undefined;
}

/** Reads our payload from pasted HTML. */
function readPayload(html: string): Payload | null {
  if (!html.includes('data-open-artifacts-clipboard') && !html.includes(LEGACY_CLIPBOARD.attribute)) return null;
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const raw =
      doc.querySelector('[data-open-artifacts-clipboard]')?.getAttribute('data-open-artifacts-clipboard') ??
      doc.querySelector(`[${LEGACY_CLIPBOARD.attribute}]`)?.getAttribute(LEGACY_CLIPBOARD.attribute);
    const read = raw ? (JSON.parse(raw) as Payload & { [LEGACY_CLIPBOARD.key]?: unknown }) : null;
    const value = read && read.openArtifacts === undefined && read[LEGACY_CLIPBOARD.key] === 'slides' ? ({ ...read, openArtifacts: 'slides' } as Payload) : read;
    return value && value.openArtifacts === 'slides' && value.v === 1 ? value : null;
  } catch {
    return null;
  }
}

/** True when the event target edits text itself (inputs, text editing). */
function inTextField(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.closest?.('[contenteditable="true"]')));
}

/** Compiles pasted slides under fresh compile (ids are made unique on insert). `read` takes what was found in them; `fonts` are families to keep besides the deck's. */
function compileSlides(sources: readonly string[], read: Diagnostic[] = [], fonts: readonly string[] = []): Slide[] {
  const faces = [...Object.values(useDeck.getState().index.faces).map((f) => f.family), ...fonts].map((f) => f.toLowerCase());
  return sources
    .map((source) => compileSlide(source, { faces: new Set(faces), lints: false }))
    .filter(({ diagnostics }) => {
      read.push(...diagnostics);
      return diagnostics.every((d) => d.level !== 'error' || isLeftBehind(d));
    })
    .map((result) => result.slide);
}

/** Compiles pasted element markup into nodes. `read` takes what was found in it; `fonts` are families to keep besides the deck's. */
function compileNodes(sources: readonly string[], read: Diagnostic[] = [], fonts: readonly string[] = []): SlideNode[] {
  const faces = [...Object.values(useDeck.getState().index.faces).map((f) => f.family), ...fonts].map((f) => f.toLowerCase());
  const result = compileSlide(`<section id="paste">${sources.join('\n')}</section>`, { faces: new Set(faces), lints: false });
  read.push(...result.diagnostics);
  return result.slide.children;
}

/** `read` emptied, for content that is read again with other fonts. */
function freshly(read: Diagnostic[]): Diagnostic[] {
  read.length = 0;
  return read;
}

/** The nodes of `sources`, or none when some of them can't be read. */
function wholeNodes(sources: readonly string[]): SlideNode[] {
  const read: Diagnostic[] = [];
  const nodes = compileNodes(sources, read);
  return read.some((d) => d.level === 'error') ? [] : nodes;
}

/** The cells on the clipboard that a paste over a table's cells fills, or undefined when it holds words. */
export function copiedCells(data: DataTransfer | null): PastedCells | 'over' | undefined {
  const text = data?.getData('text/plain') ?? '';
  const html = data?.getData('text/html') ?? '';
  const payload = readPayload(html);
  return cellsOfPaste(payload ? (payload.kind === 'elements' ? wholeNodes(payload.nodes) : []) : undefined, text, html);
}

/** Fills a table with the copied cells of `data`, if it has any, from the cell being typed in on. Typing stays in it, with all its words selected if they were and the table is no larger. */
export function pasteCellsAt(slideId: string, path: NodePath, cell: readonly [number, number], data: DataTransfer | null): boolean {
  const cells = copiedCells(data);
  if (!cells) return false;
  const words = document.activeElement?.textContent ?? '';
  const selection = window.getSelection();
  const isWhole = words !== '' && Boolean(selection?.rangeCount) && selection!.getRangeAt(0).toString() === words;
  pasteFromCell(slideId, path, cell, cells, (before, after) => {
    const [was, now] = [buildTableSpanGrid(before), buildTableSpanGrid(after)];
    if (!isWhole || now.rows > was.rows || now.cols > was.cols) return;
    // Its editor mounts first.
    setTimeout(() => {
      const editor = document.activeElement;
      if (editor && inTextField(editor)) selection?.selectAllChildren(editor);
    }, 0);
  });
  return true;
}

/**
 * Pastes a payload: slides after `anchor`, else after the chosen ones; elements
 * onto the slide. Elements go in place of the selection when it is `replacing`,
 * or when they fill the one empty picture box selected.
 */
function pastePayload(payload: Payload, replacing = false, anchor: string | undefined = menuAnchor()): void {
  const foreign = isForeign(payload);
  const read: Diagnostic[] = [];
  let leftClips = false;
  let leftUnshown = false;
  const keep = (nodes: SlideNode[]): SlideNode[] => {
    const shown = nodes.map((node) => withoutStrangeContent(node, copiedUnseen));
    leftUnshown ||= shown.some((node, i) => node !== nodes[i]);
    if (!foreign) return shown;
    leftClips ||= holdsUploadedClip(shown);
    return shown.map((node) => cleanForeign(node));
  };
  const after = (nodes: readonly SlideNode[]): void => {
    if (leftUnshown || read.some(isLeftBehind)) toast.add({ title: UNSHOWN_LEFT_OUT });
    if (leftClips) toast.add({ title: VIDEO_LEFT_OUT });
    else if (foreign) reportMissingPictures(nodes);
  };
  if (payload.kind === 'slides') {
    if (replacing) return refuseReplacement();
    const { content, faces } = withPastedFonts(payload.faces, (fonts) => compileSlides(payload.slides, freshly(read), fonts));
    const slides = content.map(({ notShown, ...slide }) => {
      const known = notShown !== undefined && copiedUnseen.has(notShown);
      leftUnshown ||= notShown !== undefined && !known;
      return { ...slide, ...(known && { notShown }), children: keep(slide.children) };
    });
    if (deckTooFull(slides, read) || slides.length === 0) return;
    const at = anchor ?? targetSlides().slice(-1)[0] ?? useView.getState().current;
    const ids = insertSlides(slides, at, slides.length === 1 ? uiText('Paste slide') : uiFormat`Paste ${slides.length} slides`, faces);
    if (ids.length === 0) return;
    if (ids.length > 1) toast.add({ title: uiFormat`Pasted ${ids.length} slides` });
    after(slides.flatMap((slide) => slide.children));
    return;
  }
  const place = gridTarget();
  if (!place) return;
  const slideId = currentSlide()?.id;
  const { selection } = useView.getState();
  const objects = payload.kind === 'elements' ? payload : undefined;
  const stills = readStills(objects?.stills);
  const paste = (): void => {
    const slide = editableEntry(slideId ?? null)?.slide;
    if (!slide) return;
    const { content, faces } = withPastedFonts(objects?.faces, (fonts) => compileNodes(payload.nodes, freshly(read), fonts));
    const copies = keep(unpackPictures(content, stills, storedStill)).map(unlockedCopy);
    const sizes = readSizes(objects?.sizes, copies.length);
    // A picture that only the other deck can show does not fill a box here.
    const fills = (): boolean => !leftClips && !(foreign && pictureSources(copies).length) && pasteFillsSelection(copies);
    const view = useView.getState();
    if (view.current === slide.id && view.selection === selection && (replacing || fills())) {
      if (!unreadable(copies, read)) replaceSelection(copies, { sizes: sizes.map((size) => size ?? undefined), faces, after: () => after(copies) });
      return;
    }
    if (cannotPaste(slide, copies, read)) return;
    const placed = copies.map((node, i) => placePasted(node, sizes[i] ?? null, objects?.from === slide.id));
    const nodes = readableHere(slide, placed, typeof objects?.ground === 'string' ? objects.ground : undefined, (path) => drawnRect(slide, path));
    leaveSlideList();
    insertPinned(nodes.length === 1 ? uiText('Paste') : uiFormat`Paste ${nodes.length} elements`, nodes, { slideId: slide.id, pasted: true, faces });
    if (place === 'grid') announce(PASTED_ONTO_SLIDE);
    after(nodes);
  };
  const storing = storeStills(stills);
  if (storing) void storing.then(paste);
  else paste();
}

/** The picture file of a paste from another deck that is one picture and nothing else: its own address only works there. */
function pictureElsewhere(payload: Payload, files: readonly File[]): { file: File; alt: string } | undefined {
  const file = files.find((one) => one.type.startsWith('image/'));
  if (!file || payload.kind !== 'elements' || payload.nodes.length !== 1 || !isForeign(payload)) return undefined;
  const nodes = compileNodes(payload.nodes);
  const [picture] = nodes;
  if (picture?.kind !== 'image' || picture.video || pictureSources(nodes).length !== 1) return undefined;
  return { file, alt: picture.alt ?? '' };
}

/** Pastes files onto the slide the paste goes to. */
function pasteFiles(files: readonly File[], alt: string, replacing: boolean): void {
  const place = gridTarget();
  if (!place) return;
  void placeFiles(files, undefined, alt, replacing ? replaceLater() : null).then(() => {
    if (place === 'grid') announce(PASTED_ONTO_SLIDE);
  });
}

/** A text box moved from the middle of the slide to where nothing is. */
function inFreeSpot(node: SlideNode): SlideNode {
  const place = node.kind === 'textbox' ? pinnedRectOf(node) : null;
  const spot = place && freeRect({ w: place.w, h: place.h });
  return spot ? ({ ...node, style: { ...node.style, left: pxValue(spot.x), top: pxValue(spot.y) } } as SlideNode) : node;
}

const inPageInk = <T extends SlideNode>(node: T): T => ({ ...node, style: { ...node.style, ...addedTextColor() } });

/** Adds what the words are: lists, headings and links kept, and tables among them as tables. */
function pasteWords(slide: Slide, text: string, html: string, replacing: boolean): boolean {
  const parts = partsOfPaste(text, html);
  const refusal = parts === 'over' ? tableTooLargeWords()
    : parts && !replacing && cellRoomRefusal(slide, parts.reduce((sum, part) => sum + ('table' in part ? part.table.rows.length * tableColumns(part.table) : 0), 0));
  if (refusal) {
    toast.add({ title: refusal });
    return true;
  }
  const lines = wordsOfPaste(text, html);
  const node = (Array.isArray(parts) ? stackOfParts(parts) : undefined) ?? (lines && nodeOfLines(lines));
  if (node && replacing) replaceSelection([node]);
  else if (node) insertPinned(uiText('Paste text'), [inFreeSpot(inPageInk(node))]);
  return node !== undefined;
}

/** Pastes text: a video link becomes a clip, anything else words on the slide. Without `html` read (undefined), plain ones. */
function pasteText(text: string, replacing: boolean, html?: string): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  const place = gridTarget();
  if (!place) return;
  if (trimmed.length > LIMITS.textChars) {
    toast.add({ title: tooLargeWords() });
    return;
  }
  const clip = replacing && !/\s/.test(trimmed) ? linkedClip(trimmed) : null;
  if (clip) return replaceSelection([clip]);
  if (/^https?:\/\/\S+$/.test(trimmed) && insertVideoLink(trimmed)) return;
  const slide = currentSlide();
  if (slide && html !== undefined && pasteWords(slide, text, html, replacing)) {
    if (!replacing && place === 'grid') announce(PASTED_ONTO_SLIDE);
    return;
  }
  const lines = trimmed.split(/\r?\n/).length;
  const size = { w: 1100, h: Math.min(800, 80 + lines * 56) };
  const box = newTextBox(freeRect(size) ?? centeredRect(size.w, size.h), '', { 'font-size': '40px' });
  const node = { ...box, blocks: [{ kind: 'text' as const, tag: 'p' as const, style: {}, runs: plainRuns(trimmed) }] };
  if (replacing) return replaceSelection([node]);
  insertPinned(uiText('Paste text'), [inPageInk(node)]);
  if (place === 'grid') announce(PASTED_ONTO_SLIDE);
}

/** Set by ⇧⌘V (Ctrl+Shift+V): the next paste asked for plain text. */
let plainAsked = false;

/** Whether the paste under way asked for plain text (read once). */
export function takePlainAsked(): boolean {
  const asked = plainAsked;
  plainAsked = false;
  return asked;
}

/** Whether words are selected on the page. */
function wordsSelected(): boolean {
  return Boolean(document.getSelection()?.toString());
}

/** Runs the clipboard command of a key press where the browser raises no event for it. */
function runTouchKey(event: KeyboardEvent): void {
  const command = touchClipboardCommand(event, {
    vendor: navigator.vendor,
    touchPoints: navigator.maxTouchPoints,
    typing: inTextField(event.target),
    overlay: hasOpenOverlay(),
    wordsSelected: wordsSelected(),
  });
  if (!command) return;
  event.preventDefault();
  if (!event.repeat) document.execCommand(command);
}

/** Installs the document copy / cut / paste handlers. Returns the uninstaller. */
export function installClipboard(): () => void {
  const onKey = (event: KeyboardEvent): void => {
    plainAsked = (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && (event.code === 'KeyV' || event.key.toLowerCase() === 'v');
  };
  const onCopy = (event: ClipboardEvent): void => {
    if (event.defaultPrevented) return;
    if (!menuCopy && (hasModalDialog() || inTextField(event.target) || useView.getState().presenting)) return;
    const current = menuCopy ?? currentPayload();
    // With rows or columns picked, copying words selected on the page is the browser's.
    if (!current || (current.lines && wordsSelected())) return;
    if (current.lines) dropRepeats();
    write(event, current.payload, current.text, current.markup, current.picture);
  };
  const onCut = (event: ClipboardEvent): void => {
    if (event.defaultPrevented || hasModalDialog() || inTextField(event.target) || useView.getState().presenting || !canChange()) return;
    const refusal = clipboardRegion() === 'slides' ? null : selectionLockRefusal();
    if (refusal) {
      event.preventDefault();
      refuse(refusal);
      return;
    }
    const current = currentPayload();
    if (!current || (current.lines && wordsSelected())) return;
    write(event, current.payload, current.text, current.markup, current.picture);
    if (current.lines) {
      dropRepeats();
      const { path, axis, lines } = current.lines;
      deleteTableLines(path, axis, lines, () => announce(lineWords.removed(axis === 'row', lines.length)));
    } else if (current.payload.kind === 'slides') deleteSlides(targetSlides());
    else deleteSelection();
  };
  const onPaste = (event: ClipboardEvent): void => {
    if (event.defaultPrevented || hasModalDialog() || inTextField(event.target) || useView.getState().presenting || !canChange()) return;
    const data = event.clipboardData;
    if (!data) return;
    const before = { text: data.getData('text/plain'), html: data.getData('text/html'), files: Array.from(data.files) };
    const plain = takePlainAsked();
    const payload = readPayload(before.html);
    if (payload && !(plain && payload.kind === 'words')) {
      event.preventDefault();
      const replacing = takeReplaceWait();
      const lone = pictureElsewhere(payload, before.files);
      if (lone) pasteFiles([lone.file], lone.alt, replacing);
      else pastePayload(payload, replacing);
      return;
    }
    const cleaned = cleanPaste(before, plain);
    const note = pasteNote(before, cleaned, false);
    if (note) toast.add({ title: note });
    if (cleaned === 'nothing') {
      event.preventDefault();
      return;
    }
    const replacing = takeReplaceWait();
    const files = cleaned.files;
    if (files.length) {
      event.preventDefault();
      pasteFiles(files, pastedFileAlt(before.html, before.text), replacing);
      return;
    }
    const address = !plain && pastedCardAddress(cleaned.text);
    if (address) {
      event.preventDefault();
      if (replacing) return replaceSelection([pastedCard(address)]);
      const place = gridTarget();
      if (!place) return;
      pasteCard(address, place === 'here' && clipboardRegion() === 'slides');
      return;
    }
    const table = plain ? undefined : pastedTable(cleaned.text, cleaned.html);
    if (table) {
      event.preventDefault();
      const slide = currentSlide();
      if (!slide || !gridTarget()) return;
      const refusal = table === 'over' ? tableTooLargeWords() : replacing ? null : cellRoomRefusal(slide, table.rows.length * tableColumns(table));
      if (table === 'over' || refusal) {
        toast.add({ title: refusal ?? tableTooLargeWords() });
        return;
      }
      const size = { w: Math.min(1600, tableColumns(table) * 320), h: Math.min(900, table.rows.length * 72) };
      const placed = pinNode(table, freeRect(size) ?? centeredRect(size.w, size.h));
      delete placed.style.height;
      if (replacing) return replaceSelection([placed]);
      insertPinned(uiText('Paste table'), [placed]);
      return;
    }
    const text = cleaned.text;
    if (text) {
      event.preventDefault();
      if (memory && text === memoryText) pastePayload(memory, replacing);
      else pasteText(text, replacing, plain ? undefined : cleaned.html);
    }
  };
  const pasteAndCloseMenu = (event: ClipboardEvent): void => {
    onPaste(event);
    if (event.defaultPrevented) closeOpenMenu();
  };
  const stopForgetting = onOtherCopies(document, () => {
    memory = null;
  });
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('keydown', runTouchKey);
  document.addEventListener('copy', onCopy);
  document.addEventListener('cut', onCut);
  document.addEventListener('paste', pasteAndCloseMenu);
  return () => {
    stopForgetting();
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('keydown', runTouchKey);
    document.removeEventListener('copy', onCopy);
    document.removeEventListener('cut', onCut);
    document.removeEventListener('paste', pasteAndCloseMenu);
    takeReplaceWait();
  };
}

/** Menu Paste (no clipboard event): uses the copy kept in memory. `after`: the slide that pasted slides follow. */
export function pasteFromMemory(after?: string): boolean {
  if (!memory || !canChange()) return false;
  pastePayload(memory, false, after);
  return true;
}

/** True when a copy is kept in memory (enables the Paste menu items). */
export function hasMemory(kind?: Payload['kind']): boolean {
  return Boolean(memory && (!kind || memory.kind === kind));
}

/** How many slides the copy kept in memory holds (0 when it holds elements, or there is none). */
export function slidesInMemory(): number {
  return memory?.kind === 'slides' ? memory.slides.length : 0;
}

/** Puts the elements kept in memory in place of the selection ("Paste to replace"). */
export function replaceFromMemory(): void {
  if (memory?.kind === 'elements') pastePayload(memory, true);
}

/** Menu Copy for slides: keeps the copy, and writes it to the clipboard through a copy event of its own. */
export function copySlidesToMemory(ids: readonly string[]): void {
  const copied = slidesCopy(ids);
  if (copied?.payload.kind !== 'slides') return;
  memory = copied.payload;
  memoryText = copied.text;
  menuCopy = copied;
  try {
    document.execCommand('copy');
  } finally {
    menuCopy = null;
  }
  const count = copied.payload.slides.length;
  toast.add({ title: count === 1 ? uiText('Slide copied') : uiFormat`${count} slides copied` });
}
