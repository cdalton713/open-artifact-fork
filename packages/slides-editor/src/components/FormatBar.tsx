/**
 * The text format strip: a small toolbar that floats next to the selected
 * text element, and stays while it is typed into.
 *
 * It holds the text style, the color, bold / italic / underline, the link,
 * the alignment and the list kind, then Properties; a selected table has these
 * for its cells, and its rows and columns; and a chart its type, colors, parts
 * and data. A diagram and what is in it have the tools for its steps, and those
 * stay when the properties panel opens; the rest shows while the panel is
 * closed. While typing with text selected, the marks, the color and the link
 * apply to the selected text (the browser's editing commands, read back by the
 * editor); otherwise they apply to the whole element.
 *
 * It sits 10px above the selection, or below it when there is no room or when
 * it would hide other words above (see `lib/floating.ts`), centered over it
 * and kept inside the visible stage, clear of the floating cards. While the
 * pointer or the focus is in it (or one of its menus is open) it stays where
 * it is, so a selection that grows under it does not pull it away. It hides
 * while the selection is moved, resized or drawn over, and fades while
 * distances show. F6 walks the focus into it (see
 * `services/focus-regions.ts`), Escape back to the slide.
 *
 * ⌘K while typing opens the strip's link field; while the strip is hidden
 * (the properties panel is open) the same field opens on its own, over the
 * selected text.
 */

import { useCardInUse } from '../services/card-in-use.ts';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { Popover as BasePopover } from '@base-ui/react/popover';
import {
  AlignCenter,
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  ArrowUpRight,
  Bold,
  Check,
  ChevronDown,
  Ellipsis,
  Italic,
  Link2,
  List,
  ListOrdered,
  PanelRight,
  Strikethrough,
  Underline,
  Unlink,
} from 'lucide-react';
import { LIMITS, isTextual, lineAligns, nodeAt, nodeHasMark, nodeUniformLink, resizeTable, changeList, textSubject, setNodeMark, tableLineCount, type NodePath, type Slide, type SlideNode, type TableNode } from '@openartifactsai/slides-core';
import { Popover, cn, isComposingKey, toast, watchPopup } from '@openartifactsai/ui';
import { alignTableColumns, cellStyle, fillTableCells, firstCell, formatTableCells, strikeTableWords, tableIsStruck, tableMarkActive, tableWords, toggleTableMark, type TableMark } from '@openartifactsai/slides-core';
import { Crop, Eraser, Highlighter, PaintBucket, Paintbrush, Subscript, Superscript } from 'lucide-react';
import { ChartToolGroup } from '../charts/ChartToolGroup.tsx';
import { DiagramToolGroup, offersSteps } from '../diagram/DiagramToolGroup.tsx';
import { useStepChoices } from '../diagram/use-step-choices.ts';
import { diagramAt } from '../lib/diagram-steps.ts';
import { cropRefusal } from './stage/crop.ts';
import { beginCrop } from './stage/crop-session.ts';
import { usePickedLines } from '../state/started.ts';
import { useTableScope } from '../state/table.ts';
import { useSelectedNodes } from '../state/selection.ts';
import { useUi } from '../state/ui.ts';
import { stageScale, toolbarMakesWay, useView } from '../state/view.ts';
import { ALIGN_KEYS, DISTRIBUTE_WORDS, alignRefusal, alignSelection, canChange, currentSlide, distributeSelection, patchNodes, selectionLockRefusal, updateNodes, updateSelection } from '../services/commands.ts';
import type { AlignEdge } from '../lib/align.ts';
import { keepsSide, placeFloatingAcross, placeFloatingToolbar, reflectionUnder, stripMiddle, type StripSpot } from '../lib/floating.ts';
import { EDGE_LINES_GUTTER } from '../lib/edge-lines.ts';
import { useMenuClearance } from './useMenuClearance.ts';
import { isLinkKey } from '../lib/shortcut-keys.ts';
import { openAddress } from '../services/location.ts';
import { flushTyping } from '../services/typing.ts';
import { linkWords, normalizeLinkAddress } from '../lib/link-address.ts';
import { linkPromptBox } from '../lib/link-prompt.ts';
import { activeEditor, editorHasMark, editorSelectionCollapsed, editorSelectionHref, editorSelectionInLink, editorSelectionLines, editorSelectionRange, editorCaretOffset, editorWordsHighlighted, formatEditor, highlightSelectedWords, linkEditorSelection, showSavedMarks, sizeSelectedWords } from './TextEditor.tsx';
import { useStageGesture } from './stage/store.ts';
import { ScaleStrip } from './ScaleStrip.tsx';
import { stripSubject } from './strip-subject.ts';
import { StripSeat } from './StripSeat.tsx';
import { useScale } from '../services/scale.ts';
import { alignSelectionText, clearSelectionFormat, readsRightToLeft, selectionIsHighlighted, shownCellSide, toggleSelectionHighlight, toggleSelectionMark, toggleSelectionStrike } from '../services/text-commands.ts';
import { allMarked, readoutName, runDown, sideNames } from '../lib/text-controls.ts';
import { textTargets, type TextTargets } from '../lib/text-targets.ts';
import { pageInk } from '../lib/ink-colors.ts';
import { flatGround } from '../lib/source-look.ts';
import { cellsInTableSize, sizeTableType, tableTypeSize } from '../lib/whole-type.ts';
import { FontMenu, putOnText } from './FontMenu.tsx';
import { familyShown, useResolvedText } from './properties/resolve.ts';
import { pxOf, textPlaceAt, typedGround } from './properties/shared.tsx';
import { announce } from '@openartifactsai/editor-kit';
import { hasOpenOverlay } from '../lib/open-overlay.ts';
import { ColorPanel, useColorGroups } from './properties/ColorField.tsx';
import { Button, NumberInput, TextInput } from './properties/kit.tsx';
import { CardGroup, hasCardControls, useSelectedCard, type SelectedCard } from './card-controls.tsx';
import { drawingInk, updateTable } from './properties/ContentSections.tsx';
import { sideIcons } from './properties/TextSection.tsx';
import { SizeButton, TextStyleControl, refocusEditor } from './TextStyleControl.tsx';
import { CHROME_CARD, CHROME_INSET } from './StageChrome.tsx';
import { isApplePlatform } from '@openartifactsai/editor-kit';
import { ChromeButton, ChromeMenu, ChromeMenuItem, ChromeMenuSeparator, FoldDivider, FoldGroup, FoldToolbar, MOD, SHIFT, Tip, TipButton, useFolded, type FoldBand } from '@openartifactsai/editor-kit/react';

/** Height of the strip, px. */
const STRIP_HEIGHT = 40;

/** Room the rotation handle takes above a selected element, px. */
const ROTATE_HANDLE = 36;

/** How far from the strip's ends the rotation handle still counts as under it, px. */
const HANDLE_CLEARANCE = 16;

const ICON = { className: 'size-4', strokeWidth: 1.75 } as const;

const ALIGNS = [
  ['left', uiText('Align left'), AlignLeft],
  ['center', uiText('Center'), AlignCenter],
  ['right', uiText('Align right'), AlignRight],
  ['justify', uiText('Justify'), AlignJustify],
] as const;

type Align = (typeof ALIGNS)[number][0];

const LIST_NAMES = { none: uiText('None'), ul: uiText('Bulleted'), ol: uiText('Numbered') } as const;

/** Aligning several elements to each other, in two rows: across, then down. */
const ITEM_ALIGNS = [
  [
    ['left', uiText('Align left'), AlignStartVertical],
    ['center', uiText('Align horizontal centers'), AlignCenterVertical],
    ['right', uiText('Align right'), AlignEndVertical],
  ],
  [
    ['top', uiText('Align top'), AlignStartHorizontal],
    ['middle', uiText('Align vertical centers'), AlignCenterHorizontal],
    ['bottom', uiText('Align bottom'), AlignEndHorizontal],
  ],
] as const satisfies readonly (readonly (readonly [AlignEdge, string, unknown])[])[];

/** True when marks should go to the text selected in the editor. */
function onSelectedText(): boolean {
  return Boolean(activeEditor()) && !editorSelectionCollapsed();
}

/** A line menu row's name: "— mixed" when only some of the selection has the line. */
function lineLabel(name: string, on: readonly boolean[]): string {
  const base = name.replace(/ \(whole text box\)$/, '');
  return on.some(Boolean) && !on.every(Boolean) ? uiFormat`${base} \u2014 mixed` : name;
}

/** Changes whole texts or cells while one may be typed into: the change is made on what is typed, and shows in the editor. */
function changeWhole(change: () => void): void {
  flushTyping();
  change();
  showSavedMarks();
}

/** Buttons of the strip must not take the focus (and the selection) from the text. */
function keepTextFocus(event: MouseEvent): void {
  const target = event.target as Element;
  if (activeEditor() && !target.closest('input, textarea, [contenteditable]')) event.preventDefault();
}

/** Re-renders on caret moves (the B / I / U state follows the caret). */
function useSelectionTick(): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    const bump = (): void => setTick((n) => n + 1);
    document.addEventListener('selectionchange', bump);
    return () => document.removeEventListener('selectionchange', bump);
  }, []);
}

/* -------------------------------------------------------------------------- */
/* Placement                                                                   */
/* -------------------------------------------------------------------------- */

/** The selection's box and the visible band of the stage, in client px. */
interface Anchor {
  left: number;
  right: number;
  top: number;
  bottom: number;
  band: { left: number; right: number; top: number; bottom: number };
}

function sameAnchor(a: Anchor | null, b: Anchor | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.left === b.left && a.right === b.right && a.top === b.top && a.bottom === b.bottom && a.band.left === b.band.left && a.band.right === b.band.right && a.band.top === b.band.top && a.band.bottom === b.band.bottom;
}

/** Measures the selected elements (or the editor) against the stage. */
function measureAnchor(paths: readonly NodePath[]): Anchor | null {
  const stage = document.querySelector<HTMLElement>('[data-open-artifacts-stage]');
  if (!stage) return null;
  const editor = activeEditor();
  const elements = editor ? [editor] : paths.map((p) => stage.querySelector<HTMLElement>(`[data-open-artifacts-path="${p.join('.')}"]`)).filter((el): el is HTMLElement => el !== null);
  if (elements.length === 0) return null;
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const el of elements) {
    const r = el.getBoundingClientRect();
    left = Math.min(left, r.left);
    right = Math.max(right, r.right);
    top = Math.min(top, r.top);
    bottom = Math.max(bottom, r.bottom);
  }
  const s = stage.getBoundingClientRect();
  // The edge lines at the stage's left keep their gutter: the strip stays clear of them (its own 8px margin included).
  const lines = document.querySelector('[data-slide-edge-lines]') ? EDGE_LINES_GUTTER - 8 : 0;
  return {
    left: Math.round(left),
    right: Math.round(right),
    top: Math.round(top),
    bottom: Math.round(bottom),
    // The top cards and the bottom toolbar float over the stage: stay between them.
    band: { left: Math.round(s.left) + lines, right: Math.round(s.right), top: Math.round(s.top + CHROME_INSET + CHROME_CARD + useView.getState().topExtra), bottom: Math.round(s.bottom - CHROME_CARD - CHROME_INSET) },
  };
}

/** Follows the selection on screen (scrolling, zooming, typing, moving) every frame. */
function useAnchor(paths: readonly NodePath[] | null): Anchor | null {
  // Kept with the selection it was measured for: a box left from the previous selection is never returned.
  const [anchor, setAnchor] = useState<{ key: string; box: Anchor } | null>(null);
  const key = paths ? paths.map((p) => p.join('.')).join(',') : null;
  useLayoutEffect(() => {
    if (!paths || key === null) {
      setAnchor(null);
      return;
    }
    let frame = 0;
    const tick = (): void => {
      const next = measureAnchor(paths);
      setAnchor((prev) => (prev?.key === key && sameAnchor(prev.box, next) ? prev : next ? { key, box: next } : null));
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
    // `key` stands for `paths` (a new array on every render).
  }, [key]);
  return anchor && anchor.key === key ? anchor.box : null;
}

/** True when the strip should stay put: the pointer is on it (or a finger pressed it), the focus is in it, or a menu, popover or dialog is open anywhere. */
function stripHeld(strip: HTMLElement | null, touched: boolean): boolean {
  if (!strip) return false;
  if (touched || strip.matches(':hover') || hasOpenOverlay()) return true;
  // Menus and popovers render outside the strip but carry its attribute.
  return document.hasFocus() && Boolean(document.activeElement?.closest('[data-open-artifacts-format-bar]'));
}

/**
 * The strip's center across, for the selection's box on screen: its
 * middle, unless the strip is held (see `stripMiddle`). Once let go, it
 * goes back to the middle within 200ms.
 */
function useStripMiddle(strip: RefObject<HTMLDivElement | null>, key: string, box: Anchor | null, typing: boolean): number {
  const last = useRef<StripSpot | null>(null);
  const touched = useRef(false);
  const [, recheck] = useState(0);
  const left = box?.left ?? 0;
  const width = box ? box.right - box.left : 0;
  const middle = stripMiddle(last.current, key, left, width, typing || stripHeld(strip.current, touched.current));
  useLayoutEffect(() => {
    // Only a box measured for this selection is a place to stay at.
    last.current = box ? { key, left, width, middle } : null;
  });
  useEffect(() => {
    const onDown = (event: PointerEvent): void => {
      touched.current = event.pointerType === 'touch' && Boolean(strip.current?.contains(event.target as Node));
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [strip]);
  const away = Math.abs(middle - (left + width / 2)) >= 0.5;
  useEffect(() => {
    if (!away || typing) return;
    const timer = setInterval(() => {
      if (!stripHeld(strip.current, touched.current)) recheck((n) => n + 1);
    }, 200);
    return () => clearInterval(timer);
  }, [away, typing, strip]);
  return middle;
}

/** The caret's box while typing. */
function caretBox(): { top: number; bottom: number } | null {
  const selection = window.getSelection();
  if (!activeEditor() || !selection?.rangeCount) return null;
  const rects = selection.getRangeAt(0).getClientRects();
  const r = rects.length ? rects[rects.length - 1]! : selection.getRangeAt(0).getBoundingClientRect();
  return r.height ? { top: r.top, bottom: r.bottom } : null;
}

/* -------------------------------------------------------------------------- */
/* The strip                                                                   */
/* -------------------------------------------------------------------------- */

/** The floating strip, and the link field ⌘K opens while the strip is hidden. */
export function FormatBar(): ReactNode {
  if (useCardInUse((s) => s.frame !== null)) return null;
  return (
    <>
      <FormatStrip />
      <LinkPrompt />
    </>
  );
}

/** The floating strip (renders nothing unless text is selected on the stage). */
function FormatStrip(): ReactNode {
  const { slide, paths, nodes, readOnly } = useSelectedNodes();
  const textEdit = useView((s) => s.textEdit);
  const tool = useView((s) => s.tool);
  const cropping = useView((s) => s.cropping);
  const gesturing = useStageGesture((s) => Boolean(s.move || s.draft || s.marquee || s.draw));
  const measuring = useStageGesture((s) => s.measuring);
  const picked = usePickedLines(s => s.picked);
  const showProperties = useView(toolbarMakesWay);
  const scaleOn = useScale((s) => s.session !== null);
  // The edge lines' card is open over the stage: the strip steps aside until it closes.
  const aside = useView((s) => s.edgeCardOpen);
  const picture = nodes.length === 1 && nodes[0]?.kind === 'image';
  const selectedCard = useSelectedCard(slide, textEdit ? [] : paths);
  const card = selectedCard && hasCardControls(selectedCard) ? selectedCard : undefined;
  const drawnChart = nodes.length === 1 && nodes[0]?.kind === 'chart' ? nodes[0] : null;
  const ink = slide && !textEdit && nodes.some((node) => node.kind === 'image' || node.kind === 'svg') && !selectionLockRefusal() ? drawingInk(slide, paths, nodes) : null;
  const diagram = slide && nodes.length === 1 && !textEdit && !picture && !card && !drawnChart && nodes[0]!.kind !== 'table' ? diagramAt(slide, paths[0]!) : null;
  const stepsOffered = useStepChoices(slide, diagram);
  const compact = useView((s) => s.compact);
  // Beside the open panel a diagram keeps the tools for its steps; the panel has the rest.
  const besidePanel = showProperties && !textEdit?.cell && !picked;
  const stepsBesidePanel = !compact && diagram !== null && selectionLockRefusal() === null && offersSteps(diagram, stepsOffered);
  const noCrop = slide && picture ? selectionLockRefusal() ?? cropRefusal(slide, paths[0]!) : null;
  const texts = slide ? textTargets(slide, paths) : null;
  const visible = scaleOn || (!readOnly && canChange() && (!besidePanel || stepsBesidePanel) && nodes.length > 0 && (picture || ink !== null || card !== undefined || drawnChart !== null || diagram !== null || Boolean(texts?.paths.length)) && tool === 'select' && !cropping && !gesturing);
  const anchor = useAnchor(visible ? paths : null);
  const strip = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (strip.current) setWidth(strip.current.offsetWidth);
  });
  // The strip also changes width on its own, when it folds into "More tools" or unfolds: it is placed again then.
  const shown = visible && anchor !== null && Boolean(slide);
  useLayoutEffect(() => {
    const node = strip.current;
    if (!shown || !node) return;
    const observer = new ResizeObserver(() => setWidth(node.offsetWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, [shown]);
  const spotKey = `${paths.map((p) => p.join('.')).join(',')}|${textEdit?.cell?.join('.') ?? ''}`;
  const middle = useStripMiddle(strip, spotKey, anchor, Boolean(textEdit && !textEdit.cell) || scaleOn);
  const typing = Boolean(textEdit);
  // The selection's foot, held the same way: a strip under it does not slide off the pointer when the text grows.
  const foot = useStripMiddle(strip, `${spotKey}|${typing}`, anchor && { ...anchor, left: anchor.top, right: 2 * anchor.bottom - anchor.top }, false);
  const scale = useView(stageScale);
  const clearance = useMenuClearance(strip, anchor && !scaleOn ? anchor.band : null);

  if (!visible || !anchor || !slide) return null;
  const { band } = anchor;
  // Scrolled out of view: hide rather than pin to an edge.
  if (!scaleOn && (anchor.bottom < band.top || anchor.top > band.bottom)) return null;
  const left = placeFloatingAcross(middle, width, band.left, band.right);
  //. A selected element
  // (not being typed into) has a rotation handle above its middle: when the
  // strip would cover it, the strip goes above the handle instead.
  const handle = (anchor.left + anchor.right) / 2;
  const lift = !textEdit && nodes.length === 1 && handle >= left - HANDLE_CLEARANCE && handle <= left + width + HANDLE_CLEARANCE ? ROTATE_HANDLE : 0;
  const place = (selBottom: number) => placeFloatingToolbar({
    selTop: anchor.top - lift,
    selBottom,
    menuH: STRIP_HEIGHT,
    bandTop: band.top,
    bandBottom: band.bottom,
    caret: caretBox,
  });
  // Under a picture the strip goes under its reflection, where there is room for that.
  const reflection = textEdit ? 0 : reflectionUnder(nodes, anchor.bottom - anchor.top);
  const clear = place(anchor.bottom + reflection);
  const placed = reflection && clear.overlaps ? place(anchor.bottom) : clear;
  const looks = placed.placed === 'above' && !placed.overlaps && !keepsSide(slide, useView.getState().selection);
  const limit = band.right - band.left - 16;
  const foldOn = (side: 'above' | 'below'): StripFold => ({ foldKey: spotKey, placed: side, band: { top: band.top, bottom: band.bottom }, limit });
  const inkColor = ink && <TextColor of="drawing" value={ink.colors.every((color) => color === ink.colors[0]) ? ink.colors[0]! : null} apply={(color) => color && ink.apply(color)} />;
  const diagramTools = diagram && <DiagramToolGroup spot={diagram} choices={stepsOffered} locked={selectionLockRefusal() !== null} panelOpen={besidePanel} />;

  return (
    <StripSeat
      strip={strip}
      left={left}
      limit={limit}
      top={placed.top}
      shift={clearance}
      placed={placed.placed}
      room={looks ? { selection: { left: anchor.left, right: anchor.right, top: anchor.top, bottom: (typing ? anchor.bottom : foot) + reflection }, band, height: STRIP_HEIGHT } : null}
      sideKey={[slide.id, spotKey, scale, showProperties, selectionLockRefusal() !== null].join('|')}
      still={scaleOn}
      aside={aside}
      measuring={measuring}
    >
      {(side) => scaleOn ? (
        <ScaleStrip />
      ) : picture || (ink && !diagram) ? (
        <div className="pointer-events-auto flex items-center gap-1 rounded-control border border-line bg-surface p-1 shadow-popup" title={picture ? (noCrop ?? uiText('Double-click the picture to crop')) : undefined}>
          {inkColor}
          {picture ? <Button icon={<Crop className="size-4" />} disabled={!!noCrop} onClick={() => beginCrop(paths[0]!)}>{uiText('Crop')}</Button> : null}
        </div>
      ) : card ? (
        <CardStrip card={card} fold={foldOn(side)} />
      ) : nodes.length === 1 && nodes[0]!.kind === 'table' ? (
        <TableStrip table={nodes[0] as TableNode} path={paths[0]!} fold={foldOn(side)} />
      ) : drawnChart ? (
        <FoldToolbar moreLabel={uiText('More tools')} aria-label={uiText('Chart')} className="min-w-0" rowClassName="h-10 gap-0.5 px-1" fold {...foldOn(side)} onMouseDown={keepTextFocus}>
          <ChartToolGroup slide={slide} path={paths[0]!} node={drawnChart} locked={selectionLockRefusal() !== null} />
          <FoldDivider />
          <FoldGroup>
            <AlignItems nodes={nodes} />
          </FoldGroup>
          <FoldDivider />
          <FoldGroup tail>
            <PropertiesButton />
          </FoldGroup>
        </FoldToolbar>
      ) : diagram && (besidePanel || !texts?.paths.length) ? (
        <FoldToolbar moreLabel={uiText('More tools')} aria-label={uiText('Diagram')} className="min-w-0" rowClassName="h-10 gap-0.5 px-1" fold {...foldOn(side)} onMouseDown={keepTextFocus}>
          {diagramTools}
          {besidePanel ? null : (
            <>
              {inkColor ? (
                <>
                  <FoldDivider />
                  <FoldGroup>{inkColor}</FoldGroup>
                </>
              ) : null}
              <FoldDivider />
              <FoldGroup tail>
                <PropertiesButton />
              </FoldGroup>
            </>
          )}
        </FoldToolbar>
      ) : texts ? (
        <Strip slide={slide} texts={texts} picked={nodes} fold={foldOn(side)} first={diagramTools} />
      ) : null}
    </StripSeat>
  );
}

/** Where a strip sits, for its "More tools" card: the selection it acts on, its side, the room the card may use and the strip's widest. */
interface StripFold {
  foldKey: string;
  placed: 'above' | 'below';
  band: FoldBand;
  limit: number;
}

/** The controls of `texts`, and those of the elements `picked` as a whole; those of the diagram they are in come `first`. */
function Strip({ slide, texts: { paths, inBoxes }, picked, fold, first }: { slide: Slide; texts: TextTargets; picked: SlideNode[]; fold: StripFold; first?: ReactNode }): ReactNode {
  useSelectionTick();
  const editing = useView((s) => s.textEdit !== null);
  const nodes = paths.map((path) => textSubject(nodeAt(slide, path)!));
  const lead = nodes.findLast(isTextual) ?? nodes.at(-1)!;
  const lines = editing ? editorSelectionLines() : null;
  const sides = nodes.flatMap((n): Align[] => (isTextual(n) ? lineAligns(n, readsRightToLeft(n)).slice(lines?.[0] ?? 0, lines ? lines[1] + 1 : undefined) : [(n.style['text-align'] ?? 'left') as Align]));
  const align = sides[0] ?? 'left';
  const alignSame = sides.every((side) => side === align);
  const down = runDown(nodes);
  const names = sideNames(down);
  const icons = sideIcons(down);
  const AlignIcon = icons[align];
  const listed = nodes.filter((node) => node.kind === 'text' || node.kind === 'list').map((node) => (node.kind === 'list' ? node.tag : 'none'));
  const listKind = listed.every((kind) => kind === listed[0]) ? listed[0] : undefined;

  const mark = (key: 'b' | 'i' | 'u'): void => {
    if (onSelectedText()) formatEditor(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline');
    else changeWhole(() => toggleSelectionMark(key));
  };
  const markOn = (key: 'b' | 'i' | 'u'): boolean =>
    editing && activeEditor() ? editorHasMark(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline') : allMarked(nodes.map((node) => ({ node })), key);
  const struck = nodes.map((n) => /line-through/.test(n.style['text-decoration'] ?? ''));
  const strike = (): void => {
    if (editing && activeEditor()) formatEditor('strikeThrough');
    else toggleSelectionStrike();
  };
  const setList = (kind: 'ul' | 'ol' | null): void => {
    const caret = editing ? editorCaretOffset() : null;
    updateNodes(paths, uiText('List'), (node) => changeList(node, kind, currentSlide()?.dir));
    refocusEditor(caret);
  };

  return (
    <FoldToolbar moreLabel={uiText('More tools')} aria-label={uiText('Text format')} className="min-w-0" rowClassName="h-10 gap-0.5 px-1" fold {...fold} onMouseDown={keepTextFocus}>
      {first ? (
        <>
          {first}
          <FoldDivider />
        </>
      ) : null}
      {nodes.some((node) => node.kind === 'text') ? (
        <>
          <FoldGroup>
            <TextStyleControl target={{ slide, paths, nodes }} />
          </FoldGroup>
          <FoldDivider />
        </>
      ) : null}
      <FoldGroup>
      <TextColor value={lead.style.color ?? null} apply={(color) => patchNodes(paths, uiText('Text color'), { color }, { coalesce: 'text-color' })} />
      <Tip label={uiText('Bold')} shortcut={`${MOD}B`}>
        <ChromeButton square aria-label={uiText('Bold')} pressed={markOn('b')} onClick={() => mark('b')}>
          <Bold {...ICON} />
        </ChromeButton>
      </Tip>
      <Tip label={uiText('Italic')} shortcut={`${MOD}I`}>
        <ChromeButton square aria-label={uiText('Italic')} pressed={markOn('i')} onClick={() => mark('i')}>
          <Italic {...ICON} />
        </ChromeButton>
      </Tip>
      <Tip label={uiText('Underline')} shortcut={`${MOD}U`}>
        <ChromeButton square aria-label={uiText('Underline')} pressed={markOn('u')} onClick={() => mark('u')}>
          <Underline {...ICON} />
        </ChromeButton>
      </Tip>
      <ChromeMenu
        tip={{ label: uiText('Underline or strikethrough') }}
        trigger={
          <ChromeButton aria-label={uiText('Underline or strikethrough')} className="-ml-0.5 w-3 min-w-0 !px-0">
            <ChevronDown className="size-3 not-in-disabled:text-chrome-muted" strokeWidth={1.5} />
          </ChromeButton>
        }
      >
        <ChromeMenuItem icon={<Underline className="size-4" />} checked={markOn('u')} keys={{ mod: true, key: 'U' }} onSelect={() => { mark('u'); refocusEditor(); }}>
          {lineLabel(uiText('Underline'), nodes.map((n) => nodeHasMark(n, 'u')))}
        </ChromeMenuItem>
        <ChromeMenuItem icon={<Strikethrough className="size-4" />} checked={struck.every(Boolean)} keys={{ mod: true, shift: true, key: 'X' }} onSelect={() => { strike(); refocusEditor(); }}>
          {editing && activeEditor() ? uiText('Strikethrough') : lineLabel(uiText('Strikethrough (whole text box)'), struck)}
        </ChromeMenuItem>
      </ChromeMenu>
      {inBoxes ? null : <LinkButton node={picked.length === 1 ? picked[0]! : null} />}
      <MoreFormattingMenu />
      </FoldGroup>
      <FoldDivider />
      <FoldGroup>
      <ChromeMenu
        tip={{ label: uiText('Alignment') }}
        trigger={
          <ChromeButton aria-label={readoutName(uiText('Alignment'), alignSame ? names[align] : uiText('Mixed'))} className="gap-0 pl-1.5 pr-0.5">
            <AlignIcon {...ICON} />
            <ChevronDown className="size-3.5 not-in-disabled:text-chrome-muted" strokeWidth={1.5} />
          </ChromeButton>
        }
      >
        {ALIGNS.map(([value, label]) => {
          const Icon = icons[value];
          return (
            <ChromeMenuItem
              key={value}
              checked={alignSame && align === value}
              icon={<Icon className="size-4" />}
              onSelect={() => {
                flushTyping();
                alignSelectionText(value, editing ? editorSelectionLines() : null);
                refocusEditor();
              }}
            >
              {down ? names[value] : label}
            </ChromeMenuItem>
          );
        })}
      </ChromeMenu>
      <AlignItems nodes={picked} />
      {listed.length > 0 ? (
        <ChromeMenu
          tip={{ label: uiText('List') }}
          trigger={
            <ChromeButton aria-label={readoutName(uiText('List'), listKind ? LIST_NAMES[listKind] : uiText('Mixed'))} pressed={listKind === 'ul' || listKind === 'ol'} className="gap-0 pl-1.5 pr-0.5">
              {listKind === 'ol' ? <ListOrdered {...ICON} /> : <List {...ICON} />}
              <ChevronDown className="size-3.5 not-in-disabled:text-chrome-muted" strokeWidth={1.5} />
            </ChromeButton>
          }
        >
          <ChromeMenuItem checked={listKind === 'none'} onSelect={() => setList(null)}>
            {uiText('No list')}
          </ChromeMenuItem>
          <ChromeMenuItem checked={listKind === 'ul'} icon={<List className="size-4" />} onSelect={() => setList('ul')}>
            {uiText('Bulleted list')}
          </ChromeMenuItem>
          <ChromeMenuItem checked={listKind === 'ol'} icon={<ListOrdered className="size-4" />} onSelect={() => setList('ol')}>
            {uiText('Numbered list')}
          </ChromeMenuItem>
        </ChromeMenu>
      ) : null}
      </FoldGroup>
      <FoldDivider />
      <FoldGroup tail>
        <PropertiesButton />
      </FoldGroup>
    </FoldToolbar>
  );
}

/** The strip shows while the properties panel is closed. */
function PropertiesButton(): ReactNode {
  const folded = useFolded();
  return (
    <Tip label={uiText('Open the Properties panel')} shortcut={`${MOD}\\`}>
      <ChromeButton square aria-label={uiText('Properties')} data-fold-more="" onClick={() => useView.getState().toggle('showProperties', true)}>
        {folded ? <PanelRight {...ICON} /> : <Ellipsis {...ICON} />}
      </ChromeButton>
    </Tip>
  );
}

/** Rows (three lines across). */
function RowsIcon(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinecap="round" aria-hidden="true">
      <path d="M3.865 4H12.135M3.865 8H12.135M3.865 12H12.135" />
    </svg>
  );
}

/** Columns (three lines down). */
function ColumnsIcon(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinecap="round" aria-hidden="true">
      <path d="M4 3.865V12.135M8 3.865V12.135M12 3.865V12.135" />
    </svg>
  );
}

const tableMarks = [
  ['b', uiText('Bold'), 'bold', Bold],
  ['i', uiText('Italic'), 'italic', Italic],
  ['u', uiText('Underline'), 'underline', Underline],
] as const;

/** The strip of a selected artifact card. */
function CardStrip({ card, fold }: { card: SelectedCard; fold: StripFold }): ReactNode {
  return (
    <FoldToolbar moreLabel={uiText('More tools')} aria-label={uiText('Linked artifact')} className="min-w-0" rowClassName="h-10 gap-1 px-1" fold {...fold} onMouseDown={keepTextFocus}>
      <CardGroup {...card} />
      <FoldDivider />
      <FoldGroup tail>
        <PropertiesButton />
      </FoldGroup>
    </FoldToolbar>
  );
}

function TableStrip({ table, path, fold }: { table: TableNode; path: NodePath; fold: StripFold }): ReactNode {
  useSelectionTick();
  const scope = useTableScope(path);
  const rows = table.rows.length;
  const cols = tableLineCount(table, 'column');
  const [r, c] = firstCell(scope);
  const style = table.rows[r]?.cells[c] ? cellStyle(table, r, c) : table.style;
  const resolved = useResolvedText([path]);
  const fonts = new Set(tableWords(table, scope).map((run) => run.marks?.look?.['font-family'] ?? style['font-family']));
  const size = tableTypeSize(table, scope) ?? resolved?.size ?? null;
  const align = shownCellSide(table, scope) ?? 'left';
  const change = (label: string, fn: (table: TableNode) => TableNode): void => changeWhole(() => updateTable(path, label, fn));
  const ownSize = pxOf((scope && table.ownCells ? table.rows[r]?.cells[c]?.style : table.style)?.['font-size']);
  const setSize = (px: number | null): void => {
    if (px !== null) {
      if (!sizeSelectedWords(px)) change(uiText('Font size'), (t) => sizeTableType(t, scope, () => px, resolved?.size));
    } else if (scope && table.ownCells) change(uiText('Font size'), (t) => cellsInTableSize(t, scope, resolved?.size));
    else changeWhole(() => patchNodes([path], uiText('Font size'), { 'font-size': undefined }));
  };
  const AlignIcon = ALIGNS.find(([position]) => position === align)?.[2] ?? AlignLeft;
  const mark = (key: TableMark, command: 'bold' | 'italic' | 'underline', label: string): void => {
    if (onSelectedText()) formatEditor(command);
    else change(label, t => toggleTableMark(t, scope, key));
  };
  const words = onSelectedText();
  const strikes = words || (scope !== null && tableWords(table, scope).length > 0);
  return (
    <FoldToolbar moreLabel={uiText('More tools')} aria-label={uiText('Table')} className="min-w-0" rowClassName="h-10 gap-1 px-1" fold {...fold} onMouseDown={keepTextFocus}>
      <FoldGroup>
        <span className="flex w-[120px] shrink-0">
          <FontMenu
            stack={fonts.size > 1 ? null : ([...fonts][0] ?? null)}
            mixed={fonts.size > 1}
            inherited={resolved ? familyShown(resolved.family) : uiText('Style default')}
            base={uiText('Style default')}
            name={(font) => uiFormat`Font: ${font}`}
            target={() => {
              const put = putOnText({ paths: [path] });
              return (pick) => {
                const done = put(pick);
                refocusEditor();
                return done;
              };
            }}
          />
        </span>
        <SizeButton size={size} own={ownSize} put={setSize} />
      </FoldGroup>
      <FoldDivider />
      <FoldGroup>
        <TextColor value={style.color ?? null} apply={color => change(uiText('Text color'), t => formatTableCells(t, scope, { color }))} />
        {tableMarks.map(([key, label, command, Icon]) => (
          <Tip key={key} label={label} shortcut={`${MOD}${key.toUpperCase()}`}>
            <ChromeButton square aria-label={label} pressed={words ? editorHasMark(command) : tableMarkActive(table, scope, key)} onClick={() => mark(key, command, label)}>
              <Icon {...ICON} />
            </ChromeButton>
          </Tip>
        ))}
        <TipButton
          square
          aria-label={uiText('Strikethrough')}
          tip={strikes ? uiText('Strikethrough') : uiText('Select some text first.')}
          shortcut={strikes ? `${SHIFT}${MOD}X` : undefined}
          disabled={!strikes}
          pressed={words ? editorHasMark('strikeThrough') : strikes && tableIsStruck(table, scope)}
          onClick={() => {
            if (onSelectedText()) formatEditor('strikeThrough');
            else change(uiText('Strikethrough'), (t) => strikeTableWords(t, scope, !tableIsStruck(t, scope)));
          }}
        >
          <Strikethrough {...ICON} />
        </TipButton>
        {scope && 'cell' in scope ? <LinkButton node={null} /> : null}
        <MoreFormattingMenu />
        <TextColor of="cells" value={style.background ?? null} apply={color => change(uiText('Cell fill'), t => {
          const slide = currentSlide();
          return fillTableCells(t, scope, color, slide ? flatGround(slide) : undefined, slide ? pageInk(slide) : undefined);
        })} />
        <ChromeMenu tip={{ label: uiText('Alignment') }} trigger={<ChromeButton square aria-label={uiText('Alignment')}><AlignIcon {...ICON} /></ChromeButton>}>
          {ALIGNS.filter(([position]) => position !== 'justify').map(([position, label, Icon]) => (
            <ChromeMenuItem key={position} icon={<Icon {...ICON} />} checked={align === position} onSelect={() => {
              change(uiText('Column alignment'), t => alignTableColumns(t, scope, position));
              refocusEditor();
            }}>{label}</ChromeMenuItem>
          ))}
        </ChromeMenu>
      </FoldGroup>
      <FoldDivider />
      <FoldGroup className="gap-1">
      <NumberInput
        aria-label={uiText('Rows')}
        title={uiText('Rows. Fewer rows drop the bottom rows\u2019 text (undoable)')}
        label={<RowsIcon />}
        value={rows}
        min={1}
        max={LIMITS.tableRows}
        className="w-[76px] shrink-0"
        onCommit={(v) => v && v !== rows && updateTable(path, uiText('Table rows'), (t) => resizeTable(t, v, tableLineCount(t, 'column')))}
      />
      <NumberInput
        aria-label={uiText('Columns')}
        title={uiText('Columns. Fewer columns drop the rightmost columns\u2019 text (undoable)')}
        label={<ColumnsIcon />}
        value={cols}
        min={1}
        max={LIMITS.tableColumns}
        className="w-[76px] shrink-0"
        onCommit={(v) => v && v !== cols && updateTable(path, uiText('Table columns'), (t) => resizeTable(t, t.rows.length, v))}
      />
      </FoldGroup>
      <FoldDivider />
      <FoldGroup tail>
        <PropertiesButton />
      </FoldGroup>
    </FoldToolbar>
  );
}

/** More formatting of the selected words, or of whole texts and cells: Highlight, Superscript, Subscript, and Clear formatting. */
function MoreFormattingMenu(): ReactNode {
  const highlighted = onSelectedText() ? editorWordsHighlighted() === true : selectionIsHighlighted();
  const applyHighlight = (): void => {
    const slide = currentSlide();
    const { textEdit } = useView.getState();
    if (!slide) return;
    if (textEdit && onSelectedText()) highlightSelectedWords(typedGround(slide, textEdit.path, textEdit.cell));
    else changeWhole(() => toggleSelectionHighlight((path) => textPlaceAt(slide, path)));
    refocusEditor();
  };
  const applyScript = (kind: 'sup' | 'sub'): void => {
    if (activeEditor()) {
      if (editorSelectionCollapsed()) {
        toast.add({ title: uiText('Select some text first.') });
        return;
      }
      formatEditor(kind === 'sup' ? 'superscript' : 'subscript');
      refocusEditor();
      return;
    }
    toggleSelectionMark(kind);
  };
  const clearFormatting = (): void => {
    if (activeEditor()) {
      if (editorSelectionCollapsed()) {
        toast.add({ title: uiText('Select some text first.') });
        return;
      }
      formatEditor('removeFormat');
      refocusEditor();
      return;
    }
    clearSelectionFormat();
  };
  return (
    <ChromeMenu
      tip={{ label: uiText('More formatting') }}
      trigger={
        <ChromeButton square aria-label={uiText('More formatting')}>
          <Highlighter {...ICON} />
        </ChromeButton>
      }
    >
      <ChromeMenuItem icon={<Highlighter className="size-4" />} checked={highlighted} checkAt="end" onSelect={applyHighlight}>
        {uiText('Highlight')}
      </ChromeMenuItem>
      <ChromeMenuItem icon={<Superscript className="size-4" />} onSelect={() => applyScript('sup')}>
        {uiText('Superscript')}
      </ChromeMenuItem>
      <ChromeMenuItem icon={<Subscript className="size-4" />} onSelect={() => applyScript('sub')}>
        {uiText('Subscript')}
      </ChromeMenuItem>
      <ChromeMenuSeparator />
      <ChromeMenuItem icon={<Eraser className="size-4" />} onSelect={clearFormatting}>
        {uiText('Clear formatting')}
      </ChromeMenuItem>
    </ChromeMenu>
  );
}

/** Aligning selected element(s) to the slide (single) or to each other (multiple). */
function AlignItems({ nodes }: { nodes: SlideNode[] }): ReactNode {
  const toSlide = nodes.length === 1;
  const label = toSlide ? uiText('Align to slide') : uiText('Align items');
  const refused = alignRefusal() ?? selectionLockRefusal();
  if (refused) {
    return (
      <Tip label={toSlide ? uiFormat`Align to slide. ${refused}` : uiFormat`Align items. ${refused}`}>
        <ChromeButton square aria-label={label} disabled>
          <AlignStartVertical {...ICON} />
        </ChromeButton>
      </Tip>
    );
  }
  return (
    <ChromeMenu
      tip={{ label }}
      trigger={
        <ChromeButton aria-label={label} className="gap-0 pl-1.5 pr-0.5">
          <AlignStartVertical {...ICON} />
          <ChevronDown className="size-3.5 not-in-disabled:text-chrome-muted" strokeWidth={1.5} />
        </ChromeButton>
      }
    >
      {ITEM_ALIGNS.map((row, i) => [
        i > 0 ? <ChromeMenuSeparator key={`sep${i}`} /> : null,
        ...row.map(([edge, label, Icon]) => (
          <ChromeMenuItem key={edge} icon={<Icon className="size-4" />} keys={toSlide ? undefined : { alt: true, key: ALIGN_KEYS[edge] }} onSelect={() => { alignSelection(edge); refocusEditor(); }}>
            {label}
          </ChromeMenuItem>
        )),
      ])}
      {nodes.length > 2 ? (
        <>
          <ChromeMenuSeparator />
          <ChromeMenuItem icon={<AlignHorizontalDistributeCenter className="size-4" />} onSelect={() => { distributeSelection('x'); refocusEditor(); }}>
            {DISTRIBUTE_WORDS.x.name}
          </ChromeMenuItem>
          <ChromeMenuItem icon={<AlignVerticalDistributeCenter className="size-4" />} onSelect={() => { distributeSelection('y'); refocusEditor(); }}>
            {DISTRIBUTE_WORDS.y.name}
          </ChromeMenuItem>
        </>
      ) : null}
    </ChromeMenu>
  );
}

/** Text color: of the selected text while typing, else of the element. Also the fill of cells, and the one color of a drawing. */
function TextColor({ value, apply, of = 'text' }: { value: string | null; apply: (color?: string) => void; of?: 'text' | 'cells' | 'drawing' }): ReactNode {
  const fill = of === 'cells';
  const label = fill ? uiText('Cell fill') : of === 'drawing' ? uiText('Color') : uiText('Text color');
  const groups = useColorGroups();
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      side="bottom"
      align="start"
      subject={stripSubject}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) refocusEditor();
      }}
      trigger={
        <ChromeButton square aria-label={label} title={label} className="flex-col gap-0">
          {fill ? <PaintBucket {...ICON} /> : of === 'drawing' ? <Paintbrush {...ICON} /> : <span className="text-[14px] font-semibold leading-none">A</span>}
          <span className="mt-0.5 h-[3px] w-4 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)]" style={{ background: value ?? 'currentColor' }} />
        </ChromeButton>
      }
    >
      <div data-open-artifacts-format-bar className="w-60">
        <ColorPanel
          value={value}
          groups={groups}
          allowNone={fill}
          onClose={() => {
            setOpen(false);
            refocusEditor();
          }}
          onPick={(color) => {
            if (fill) return apply(color ?? undefined);
            if (!color) return;
            if (onSelectedText()) {
              // Coloring a run puts focus back in the text, so the popover
              // closes with it: otherwise Escape would end the edit under it.
              formatEditor('foreColor', color);
              setOpen(false);
            } else apply(color);
          }}
        />
      </div>
    </Popover>
  );
}

/** Link buttons on screen: while one is, ⌘K opens its field rather than the one of {@link LinkPrompt}. */
let linkButtonsShown = 0;

/** The keyboard shortcuts are open over the link field: it stays, with what is typed in it. */
const underShortcuts = (): boolean => useUi.getState().dialog === 'shortcuts';

/** How the link field closed: saved, cancelled, or neither (a press elsewhere), which loses what was typed. */
type LinkFieldEnd = 'saved' | 'cancelled';

/**
 * The link field: the address, then Open, Remove (when there is a link) and
 * Save. It links the text selected while typing, or else the whole selected
 * elements, and calls `onDone` once it has.
 */
function LinkFields({ node, onDone, draft }: { node: SlideNode | null; onDone: (end: LinkFieldEnd) => void; draft: RefObject<string | null> }): ReactNode {
  const [current] = useState(() => editorSelectionHref() ?? (node ? nodeUniformLink(node) : undefined));
  const [before] = useState(() => (node ? JSON.stringify(node) : null));
  const [url, setUrl] = useState(current ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const hintId = useId();
  const typed = url.trim();
  const address = normalizeLinkAddress(url);
  useEffect(() => {
    input.current?.select();
    if (input.current) input.current.scrollLeft = 0;
  }, []);
  const save = (): void => {
    if (typed === (current ?? '') && typed !== '') return onDone('cancelled');
    if (!address) {
      setProblem(linkWords.invalid);
      announce(linkWords.invalid);
      return;
    }
    if (onSelectedText() || editorSelectionInLink()) linkEditorSelection(address);
    else {
      if (changedMeanwhile()) return;
      updateSelection(uiText('Link'), (n) => setNodeMark(n, 'href', address));
    }
    onDone('saved');
  };
  /** The selected element changed since the field opened: its link is left alone, the address stays to copy. */
  const changedMeanwhile = (): boolean => {
    const slide = currentSlide();
    const paths = useView.getState().selection;
    const now = slide && paths.length === 1 ? nodeAt(slide, paths[0]!) : undefined;
    if (before === null || JSON.stringify(now) === before) return false;
    toast.add({ title: linkWords.changed });
    return true;
  };
  const remove = (): void => {
    if (activeEditor()) formatEditor('unlink');
    else if (changedMeanwhile()) return;
    else updateSelection(uiText('Remove link'), (n) => setNodeMark(n, 'href', undefined));
    onDone('saved');
  };
  const openOff = address ? null : typed ? linkWords.invalid : linkWords.openOff;
  draft.current = typed !== (current ?? '') && typed !== '' ? typed : null;
  return (
    <div data-open-artifacts-format-bar className="flex w-80 flex-col gap-1">
      <div className="flex items-center gap-1">
        <Link2 aria-hidden className={cn('size-4 shrink-0', problem ? 'text-danger' : 'text-fg-muted')} strokeWidth={1.75} />
        <TextInput
          ref={input}
          autoFocus
          aria-label={linkWords.field}
          data-open-artifacts-link-field=""
          data-open-artifacts-unsaved={draft.current === null ? undefined : ''}
          placeholder={linkWords.placeholder}
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? hintId : undefined}
          value={url}
          onChange={(event) => {
            setProblem(null);
            setUrl(event.target.value);
          }}
          onKeyDown={(event) => {
            if (isLinkKey(event, isApplePlatform())) event.preventDefault();
            if (isComposingKey(event.nativeEvent)) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              onDone('cancelled');
            } else if (event.key === 'Enter') {
              event.preventDefault();
              if (!event.repeat) save();
            }
          }}
        />
        <ChromeButton
          square
          aria-label={linkWords.open}
          title={openOff ?? linkWords.open}
          disabled={openOff !== null}
          onClick={() => {
            if (address) openAddress(address);
          }}
        >
          <ArrowUpRight {...ICON} />
        </ChromeButton>
        {current ? (
          <ChromeButton square aria-label={linkWords.remove} title={linkWords.removeTip} onClick={remove}>
            <Unlink {...ICON} />
          </ChromeButton>
        ) : null}
        <ChromeButton square aria-label={linkWords.save} title={uiFormat`${linkWords.save} (Enter)`} disabled={problem !== null || typed === ''} onClick={save}>
          <Check {...ICON} />
        </ChromeButton>
      </div>
      {problem ? (
        <p id={hintId} role="alert" className="ms-6 text-[12px] text-danger">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

/** The strip's link button and its field. */
function LinkButton({ node }: { node: SlideNode | null }): ReactNode {
  const [open, setOpen] = useState(false);
  const current = editorSelectionHref() ?? (node ? nodeUniformLink(node) : undefined);
  const typing = Boolean(activeEditor());
  const requests = useUi((s) => s.linkRequests);
  const draft = useRef<string | null>(null);
  const ended = useRef<LinkFieldEnd | null>(null);
  // Only a request made while the button is shown opens it: one made while the strip was hidden is not kept for later.
  const seen = useRef(requests);
  useEffect(() => {
    linkButtonsShown++;
    return () => {
      linkButtonsShown--;
    };
  }, []);
  useEffect(() => {
    if (requests === seen.current) return;
    seen.current = requests;
    setOpen(true);
  }, [requests]);
  const close = (end: LinkFieldEnd | null): void => {
    if (end === null && draft.current !== null) announce(linkWords.unsaved);
    draft.current = null;
    ended.current = end;
    setOpen(false);
  };
  // The words it was opened for are let go when their typing ends, by a right click on something else say.
  const editing = useView((s) => s.textEdit !== null);
  const heldWords = useRef(false);
  useEffect(() => {
    if (open && heldWords.current && !editing) close(null);
    heldWords.current = open && editing;
  }, [open, editing]);
  const tip = linkWords.button(typing, current);
  return (
    <Popover
      open={open}
      side="bottom"
      align="start"
      subject={stripSubject}
      onOpenChange={(next) => {
        if (!next && underShortcuts()) return;
        if (next && !typing && current !== undefined) {
          // A selected element's link button takes its link off.
          updateSelection(uiText('Remove link'), (n) => setNodeMark(n, 'href', undefined));
          return;
        }
        if (next) {
          ended.current = null;
          setOpen(true);
          return;
        }
        close(ended.current);
        refocusEditor();
      }}
      trigger={
        <ChromeButton square aria-label={uiText('Link')} title={uiFormat`${tip} (${MOD}K)`} pressed={Boolean(current)} data-fold-keep="">
          <Link2 {...ICON} />
        </ChromeButton>
      }
    >
      <LinkFields
        node={node}
        draft={draft}
        onDone={(end) => {
          ended.current = end;
          close(end);
          refocusEditor();
        }}
      />
    </Popover>
  );
}

/**
 * The link field on its own, over the text being typed into: what ⌘K opens
 * while the strip (and its link button) is hidden. Escape or a press outside
 * closes it and gives the focus back to the text.
 */
function LinkPrompt(): ReactNode {
  const requests = useUi((s) => s.linkRequests);
  const editing = useView((s) => Boolean(s.textEdit));
  const { nodes } = useSelectedNodes();
  const seen = useRef(requests);
  const [range, setRange] = useState<Range | null>(null);
  const promptDraft = useRef<string | null>(null);
  useEffect(() => {
    if (requests === seen.current) return;
    seen.current = requests;
    if (linkButtonsShown > 0 || !activeEditor()) return;
    setRange(editorSelectionRange());
  }, [requests]);
  useEffect(() => {
    if (!editing) setRange(null);
  }, [editing]);
  if (!range || !editing) return null;
  const editor = activeEditor();
  // Measured on every placement, so the field follows the text when the stage scrolls.
  const anchor = {
    contextElement: editor ?? undefined,
    getBoundingClientRect: (): DOMRect => {
      const r = range.getBoundingClientRect();
      const box = linkPromptBox({ x: r.x, y: r.y, width: r.width, height: r.height }, { width: window.innerWidth, height: window.innerHeight });
      return DOMRect.fromRect(box);
    },
  };
  const close = (): void => setRange(null);
  return (
    <BasePopover.Root
      open
      onOpenChange={(next) => {
        if (next || underShortcuts()) return;
        if (promptDraft.current !== null) announce(linkWords.unsaved);
        promptDraft.current = null;
        close();
        refocusEditor();
      }}
    >
      <BasePopover.Portal>
        <BasePopover.Positioner anchor={anchor} side="top" align="start" sideOffset={8} collisionPadding={8} className="z-[1000]">
          <BasePopover.Popup ref={watchPopup} aria-label={uiText('Link')} finalFocus={false} className={cn(POPUP_LOOK, 'p-3')}>
            <LinkFields
              node={nodes.length === 1 ? nodes[0]! : null}
              draft={promptDraft}
              onDone={() => {
                promptDraft.current = null;
                close();
                refocusEditor();
              }}
            />
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}

/** The look of the UI kit's popovers. */
const POPUP_LOOK =
  'rounded-lg bg-surface text-[13px] text-fg shadow-popup outline-none origin-[var(--transform-origin)] transition-[opacity,transform] duration-100 data-[starting-style]:opacity-0 data-[starting-style]:scale-95 data-[ending-style]:opacity-0';
