/**
 * Renders one slide model to DOM at canvas size (1920×1080).
 *
 * Layering follows the format: pinned children of the section are placed
 * against the section; all flow children paint as ONE layer (the flow root,
 * which carries the section's layout declarations) at the source position of
 * the first flow child. Every element carries `data-open-artifacts-path` (its path key),
 * which is how the editor hit-tests and measures what it draws.
 *
 * The same component draws the editing stage, rail thumbnails, the presenter
 * and export captures; `RenderOptions` says which.
 */

import { uiText } from '../i18n/locale.ts';
import { LinkedCard } from './LinkedCard.tsx';
import { cardAt, cardTitleUnderlined, coversSlide, previewAllowed } from '../lib/cards.ts';
import { chartKindName } from '../lib/chart-names.ts';
import {
  createContext,
  memo,
  useContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  inPaintOrder,
  isPinned,
  gradientBoxSize,
  hasNoVisibleContent,
  isUnder,
  isSoundFile,
  pictureFlipScale,
  readPx,
  restsOffSlide,
  scaleOutlinePath,
  starterLeft,
  defaultMarker,
  itemKind,
  levelStyle,
  lineSpaceAbove,
  markerText,
  nestedKind,
  seamShadows,
  pathKey,
  unicodeMathToMathMl,
  equationLines,
  joinEquations,
  LONGEST_EQUATION,
  videoEmbedUrl,
  videoThumbnailUrl,
  withSvgPictures,
  WORDS_LOOK_PROPERTIES,
  chartDisplayKind,
  chartInWords,
  chartLook,
  type BoxNode,
  type CellPicture,
  type ChartNode,
  type ConnectorNode,
  type IconNode,
  type ImageNode,
  type LineLook,
  type ListNode,
  type NodePath,
  type Run,
  linkPhrases,
  type ShapeNode,
  type Slide,
  type SlideNode,
  type StyleMap,
  svgDescription,
  type SvgNode,
  fitOf,
  tableCellStyles,
  type TableCell,
  type TableNode,
  type TextBoxNode,
  type TextNode,
  type TimingEffect,
  type EmbedNode,
  type WordsLook,
} from '@openartifactsai/slides-core';
import { Video, Volume2 } from 'lucide-react';
import { ChartDrawing, type ChartDrawingProps } from '../charts/ChartDrawing.tsx';
import type { SceneArrival } from '../code-frames/arrival.ts';
import { CodeStage } from '../code-frames/CodeStage.tsx';
import { scriptOf, scriptStyle } from '../lib/script-text.ts';
import {
  boxBlocks,
  cellLines,
  cellLineStyle,
  cellSide,
  cellBoxStyle,
  cellReadsRtl,
  columnsStyle,
  drawnLines,
  inlineMarkerStyle,
  isNumbered,
  listItemStyle,
  markerFontStyle,
  paragraphLineStyle,
  underItemStyle,
  type CellSide,
  type DrawnLine,
} from '../lib/text-lines.ts';
import { setsOwnBreaks } from '../lib/typed-breaks.ts';
import { uprightSize } from '../lib/vertical-room.ts';
import { useDeck } from '../state/deck.ts';
import { ClipPlayButton, ClipPlayer, ClipSign, soundButtonLabel } from './clip.tsx';
import { SECTION_LAYOUT, SLIDE_CLASS, buildVariables, fitted, toReactStyle, installSlideStyles, withItemMargin } from './css.ts';
import { embedState, restingStep } from './embed-state.ts';
import { embedDocument, mountEmbedStill, type EmbedStill } from './embed-still.ts';
import { emptyHint } from './empty-hint.ts';
import { useSlidePictures } from './still-pictures.ts';
import { useDrawnConnector } from './anchors.ts';
import { useTextFit } from './fit.ts';
import { useColumnFit } from './table-columns.ts';
import { TAB_ATTR, tabsAttribute, useTabStops } from './tab-stops.ts';
import { objectBuilds } from '../services/builds.ts';
import type { WalkedDeck } from '../services/deck-walk.ts';
import { useFocusTakers } from '../services/frame-focus.ts';
import { guardSmil } from '../services/motion.ts';
import { ICON_GLYPHS } from './icons.tsx';
import {
  connectorGeometry,
  connectorStroke,
  dashArray,
  diamondHeadPath,
  dotHead,
  headWings,
  parseStroke,
  polylineData,
  connectorData,
  SHAPE_POLYGONS,
} from './geometry.ts';
import { shapeGradientPaint, shapeInk } from './shape-paint.ts';
import { shaftCap } from './stroke.ts';
import { useDrawnPicture, type DrawnPicture } from './drawn-picture.ts';
import { shownCrop } from '../lib/svg-files.ts';

/* -------------------------------------------------------------------------- */
/* Options                                                                     */
/* -------------------------------------------------------------------------- */

/** Where a slide is being drawn. */
export type RenderMode = 'edit' | 'thumb' | 'present' | 'export';

/** Where a build-animated element is in its life while presenting. */
export type BuildPhase = 'before' | 'entering' | 'shown' | 'exiting' | 'gone';

/** The state of an object that comes in part by part (`BuildSpec.by`). A part not in `parts` has no build. */
export interface PartPhases {
  whole: BuildPhase;
  parts: ReadonlyMap<number, BuildPhase>;
  effect: TimingEffect;
}

/** Build state of a slide's pinned children, keyed by child index. */
export type BuildPhases = ReadonlyMap<number, BuildPhase | PartPhases>;

/** How a slide is drawn. */
export interface RenderOptions {
  mode: RenderMode;
  /** Live thumbnails may wait for the viewport. Snapshots also use thumb mode, but render off screen. */
  lazyImages?: boolean;
  /** Capture embeds when an export needs a static picture. */
  captureEmbeds?: boolean;
  /** A thumbnail that stays on show while the deck is edited: stills of its embeds take turns, and an old one stays until its page is photographed again. */
  stillsInTurn?: boolean;
  /** Pictures keep moving whatever the person asked for: on a layer no one sees. */
  picturesAsWritten?: boolean;
  /** Turns an asset reference (`/_blob/…`, `project/ds/…`) into a URL. */
  resolveSrc: (src: string) => string;
  /**
   * Replaces the rendering of one node (in-place text editing). Return
   * undefined to draw the node normally.
   */
  override?: (node: SlideNode, path: NodePath) => ReactNode | undefined;
  /** Present mode: the phase of each build-animated pinned child. */
  builds?: BuildPhases;
  /** Present mode: builds played so far (told to embedded pages). */
  step?: number;
  /** The step the slide rests at outside a show. */
  restingStep?: number;
  /** Present mode: clips started by a click (keys are path keys). */
  startedClips?: ReadonlySet<string>;
  /** Present mode: called when a click-to-start clip is clicked. */
  onStartClip?: (key: string) => void;
  /** Present mode, on the slide being left: what its embeds show, by path key. One without a picture is not drawn. */
  embedPictures?: ReadonlyMap<string, string | HTMLCanvasElement>;
  /** Present mode in a show window of its own: links stay inert and embeds draw as stills. */
  showWindow?: boolean;
  /** Present mode, on a slide that is not on screen. Ahead of its turn only its live artifacts are drawn. */
  showPart?: 'ahead' | 'leaving';
  /** Present mode: the show walks the artifact that fills the slide, if that is a deck. */
  walkedDeck?: WalkedDeck;
  /** Edit mode: what lies past the slide's edges shows too. */
  spills?: boolean;
  /** Edit mode: draws a chart so that it can be worked on in place. */
  drawChart?: (drawing: ChartDrawingProps, path: NodePath) => ReactNode;
  /** Current slide id (passed to code frames). */
  slideId?: string;
  /** The slide's language, for the numbers and dates of its charts. */
  lang?: string;
  /** Optional `project/scene.js` override (used in exports/thumbnails). */
  sceneJs?: string;
  sceneArrival?: SceneArrival;
  scenePaused?: boolean;
  sceneNotes?: string;
}

const identity = (src: string): string => src;

/** Links are drawn as real ones: while presenting in this page (components/present/link-elements.ts makes them open). */
function linksLive(options: RenderOptions): boolean {
  return options.mode === 'present' && options.showWindow !== true;
}
const DEFAULT_OPTIONS: RenderOptions = { mode: 'edit', resolveSrc: identity };
const LiveCards = createContext(false);
const OptionsContext = createContext<RenderOptions>(DEFAULT_OPTIONS);

/** Clips that may play at once on one slide (uploaded and hosted alike). */
export const LIVE_CLIP_CAPACITY = 4;

/**
 * Hands out playback slots on one slide. A clip takes a slot before it
 * mounts its player and gives it back when it unmounts; a clip that found no
 * free slot shows its poster and tries again whenever one is given back.
 */
export interface ClipCapacity {
  take(): boolean;
  give(): void;
  onFree(listener: () => void): () => void;
}

/** A fresh capacity of `limit` slots. */
export function createClipCapacity(limit = LIVE_CLIP_CAPACITY): ClipCapacity {
  let used = 0;
  const listeners = new Set<() => void>();
  return {
    take() {
      if (used >= limit) return false;
      used++;
      return true;
    },
    give() {
      used = Math.max(0, used - 1);
      for (const listener of [...listeners]) listener();
    },
    onFree(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

const ClipCapacityContext = createContext<ClipCapacity | null>(null);

/** True while this clip holds a playback slot (always true outside a capacity). */
function useClipSlot(active: boolean): boolean {
  const capacity = useContext(ClipCapacityContext);
  const [held, setHeld] = useState(false);
  useLayoutEffect(() => {
    if (!active || !capacity) return;
    let mine = false;
    const attempt = (): void => {
      if (mine || !capacity.take()) return;
      mine = true;
      setHeld(true);
    };
    attempt();
    const unsubscribe = capacity.onFree(attempt);
    return () => {
      unsubscribe();
      setHeld(false);
      if (mine) capacity.give();
    };
  }, [active, capacity]);
  return !capacity || held;
}

/** Options of the slide being drawn. */
export function useRenderOptions(): RenderOptions {
  return useContext(OptionsContext);
}

/* -------------------------------------------------------------------------- */
/* Shared helpers                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Size of an element's content box, kept current. The ref is re-read after
 * every render, so an element mounted later (after a placeholder) or swapped
 * for another is still observed.
 */
export function useElementSize(ref: RefObject<Element | null>): { w: number; h: number } | null {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [el, setEl] = useState<Element | null>(null);
  // Runs after every render: picks up the element once it exists.
  useLayoutEffect(() => {
    if (ref.current !== el) setEl(ref.current);
  });
  useLayoutEffect(() => {
    if (!el) return;
    const read = (): void => {
      const rect = el.getBoundingClientRect();
      const box = el as HTMLElement;
      // offsetWidth is unscaled (the stage is CSS-scaled); SVG has none, fall back to the client box.
      const w = box.offsetWidth ?? (el as SVGGraphicsElement).clientWidth ?? rect.width;
      const h = box.offsetHeight ?? (el as SVGGraphicsElement).clientHeight ?? rect.height;
      setSize((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }));
    };
    read();
    // An element drawn into another window is watched by that window's observer.
    const Observer = el.ownerDocument.defaultView?.ResizeObserver ?? (typeof ResizeObserver === 'undefined' ? undefined : ResizeObserver);
    if (!Observer) return;
    const observer = new Observer(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return size;
}

/** The inline style of an `svg` element's markup: `prop:value;…`. */
function cssText(style: StyleMap): string {
  return Object.entries(style)
    .map(([k, v]) => `${k}:${v}`)
    .join(';');
}

/** `box-shadow` layers as `drop-shadow()` filters (outer shadows only; spread is dropped). */
function dropShadows(boxShadow: string | undefined): string {
  if (!boxShadow) return '';
  const layers: string[] = [];
  for (const layer of boxShadow.split(/,(?![^(]*\))/)) {
    const text = layer.trim();
    if (!text || text.startsWith('inset')) continue;
    const lengths = text.match(/-?[\d.]+px/g) ?? [];
    const color = text.replace(/-?[\d.]+px/g, '').trim() || 'rgba(0,0,0,0.3)';
    const [x = '0px', y = '0px', blur = '0px'] = lengths;
    layers.push(`drop-shadow(${x} ${y} ${blur} ${color})`);
  }
  return layers.join(' ');
}

/** Class name of the build state of a pinned child, or of a part of it. */
function buildClass(phase: BuildPhase | undefined, builds: { in?: { effect: TimingEffect }; out?: { effect: TimingEffect } }): string | undefined {
  switch (phase) {
    case 'before':
    case 'gone':
      return 'open-artifacts-build-hidden';
    case 'entering':
      return `open-artifacts-build-in open-artifacts-fx-${builds.in?.effect ?? 'fade'}`;
    case 'exiting':
      return `open-artifacts-build-out open-artifacts-fx-${builds.out?.effect ?? 'fade'}`;
    default:
      return undefined;
  }
}

function partClass(state: BuildPhase | PartPhases | undefined, part: number): string | undefined {
  return typeof state === 'object' ? buildClass(state.parts.get(part), { in: state }) : undefined;
}

type PartAttributes = (part: number) => { className?: string; 'data-open-artifacts-piece': number };

/** Attributes for each part of an object that comes in part by part; undefined when it comes in whole. */
function partAttributes(node: SlideNode, path: NodePath, options: RenderOptions): PartAttributes | undefined {
  if (path.length !== 1 || !node.buildIn?.by) return undefined;
  const state = options.builds?.get(path[0]!);
  return (part) => ({ className: partClass(state, part), 'data-open-artifacts-piece': part });
}

/** Common attributes of a rendered element. */
interface NodeFrame {
  className?: string;
  'data-open-artifacts-path': string;
  'data-open-artifacts-kind': SlideNode['kind'];
  'data-slide-anchor'?: string;
}

function frameOf(node: SlideNode, path: NodePath, className: string | undefined, phase?: BuildPhase | PartPhases): NodeFrame {
  // A box's children are its parts.
  const build = path.length === 1 ? buildClass(typeof phase === 'object' ? phase.whole : phase, objectBuilds(node)) : path.length === 2 ? partClass(phase, path[1]!) : undefined;
  const layer = isUnder(node) ? 'open-artifacts-under' : undefined;
  const host = node.kind === 'box' && node.children.some(isUnder) ? 'open-artifacts-over' : undefined;
  const classes = [className, build, layer, host].filter(Boolean).join(' ');
  return { className: classes || undefined, 'data-open-artifacts-path': pathKey(path), 'data-open-artifacts-kind': node.kind, 'data-slide-anchor': node.kind === 'connector' ? undefined : node.id };
}

/* -------------------------------------------------------------------------- */
/* Rich text                                                                   */
/* -------------------------------------------------------------------------- */

/** An equation as MathML. One too long to draw, or in a browser that draws none, shows as its source. */
function EquationView({ source, lines, style }: { source: string; lines: ReturnType<typeof equationLines>; style?: CSSProperties }): ReactNode {
  if (typeof MathMLElement === 'undefined' || source.length > LONGEST_EQUATION) {
    return <span data-words="math" style={style}>{lines.flatMap(({ text }, at) => (at ? [<br key={at} />, text] : [text]))}</span>;
  }
  const drawn = lines.map(({ text, alone }) => `<bdi dir="ltr">${unicodeMathToMathMl(text, alone)}</bdi>`).join('<br>');
  return <span data-words="math" data-math-source={source} style={style} dangerouslySetInnerHTML={{ __html: drawn }} />;
}

/** Draws runs: marks as inline elements, UnicodeMath as MathML, `\n` as line breaks, tabs as the spans {@link useTabStops} sets. */
export function RunsView({ runs: written, linkable, listed }: { runs: readonly Run[]; linkable: boolean; listed?: boolean }): ReactNode {
  const joined = joinEquations(written);
  const equations = joined.flatMap((run, at) => (run.marks?.math && run.text ? [equationLines(joined, at, listed)] : []));
  let equation = 0;
  const out: ReactNode[] = linkPhrases(joined).map(({ href, plain, runs }, index) => {
    const phrase = runs.map((run, part) => {
      const marks = run.marks;
      if (marks?.math) {
        let content: ReactNode = <EquationView source={run.text} lines={equations[equation++]!} style={marks.look && wordsStyle(marks.look)} />;
        if (marks.color) content = <span style={{ color: marks.color }}>{content}</span>;
        return <RunFragment key={part}>{content}</RunFragment>;
      }
      const lines = run.text.split('\n');
      let content: ReactNode = lines.flatMap((line, j) => (j === 0 ? drawTabs(line) : [<br key={`br${j}`} />, ...drawTabs(line, j)]));
      const Script = scriptOf(marks);
      const { 'font-size': size, ...look } = marks?.look ?? {};
      if (marks?.look) content = <span data-words="" style={wordsStyle(Script ? look : marks.look)}>{content}</span>;
      if (marks?.color || marks?.regular) content = <span style={{ color: marks.color, fontWeight: marks.regular && !marks.b ? 400 : undefined }}>{content}</span>;
      if (Script) content = <Script style={size ? scriptStyle(Script, size) : undefined}>{content}</Script>;
      if (marks?.u) content = <u>{content}</u>;
      if (marks?.i) content = <i>{content}</i>;
      if (marks?.b) content = <b>{content}</b>;
      return <RunFragment key={part}>{content}</RunFragment>;
    });
    if (!href) return <RunFragment key={index}>{phrase}</RunFragment>;
    const line = plain ? { textDecoration: 'none' } : undefined;
    return linkable ? (
      <a key={index} href={href} style={line} target={href.startsWith('mailto:') ? undefined : '_blank'} rel={href.startsWith('mailto:') ? undefined : 'noopener noreferrer'}>{phrase}</a>
    ) : (
      // Off the presenter a link only shows: neither a click nor a middle click follows it.
      <a key={index} href={href} style={line} onClick={(e) => e.preventDefault()} onAuxClick={(e) => e.preventDefault()} tabIndex={-1}>{phrase}</a>
    );
  });
  // A trailing line break needs something after it to show the empty line.
  const last = joined[joined.length - 1];
  if (last && last.text.endsWith('\n')) out.push(<br key="tail" />);
  if (joined.length === 0 || (joined.length === 1 && last!.text === '')) out.push(<br key="empty" />);
  return out;
}

function drawTabs(line: string, row = 0): ReactNode[] {
  return line.split('\t').flatMap((words, i) => (i === 0 ? [words] : [<span key={`tab${row}-${i}`} {...{ [TAB_ATTR]: '' }}>{'\t'}</span>, words]));
}

/** The React style of a `<span data-words>`'s look. */
function wordsStyle(look: WordsLook): CSSProperties {
  const style: Record<string, string> = {};
  for (const property of WORDS_LOOK_PROPERTIES) {
    const value = look[property];
    if (value) style[property.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = value;
  }
  return style;
}

function RunFragment({ children }: { children: ReactNode }): ReactNode {
  return children;
}

/* -------------------------------------------------------------------------- */
/* Node renderers                                                              */
/* -------------------------------------------------------------------------- */

interface NodeProps<N extends SlideNode = SlideNode> {
  node: N;
  path: NodePath;
}

const hasOwnLines = (node: TextNode): boolean => Boolean(node.lineSpaces?.length || node.lineLooks?.length);

/** The words of a paragraph whose lines carry their own look or room above, or come in one by one. `around` is the style of the text box it is in. */
function ParagraphLines({ node, linkable, around, part }: { node: TextNode; linkable: boolean; around?: StyleMap; part?: PartAttributes }): ReactNode {
  return drawnLines(node.runs, node).map((line, idx) => (
    <span key={idx} data-open-artifacts-line={idx} {...part?.(idx)} style={paragraphLineStyle(line, idx, { ...around, ...node.style })}>
      {line.marker && line.look ? <span aria-hidden style={inlineMarkerStyle(line.look)}>{markerText(line.marker.type, line.marker.number)}</span> : null}
      <RunsView runs={line.runs} linkable={linkable} />
    </span>
  ));
}

/** Sample words nobody typed over yet, drawn faint on the canvas. */
function StarterHint({ children }: { children: ReactNode }): ReactNode {
  return <span data-open-artifacts-hint="">{children}</span>;
}

function TextView({ node, path, label }: NodeProps<TextNode> & { label?: boolean }): ReactNode {
  const ref = useRef<HTMLElement>(null);
  const options = useRenderOptions();
  useTextFit(ref, fitOf(node), [node]);
  useTabStops(ref, [node]);
  const Tag = node.tag;
  const style = toReactStyle(node.style, { resolveUrl: options.resolveSrc });
  if (node.fit === 'grow') style.flexShrink = 0;
  Object.assign(style, columnsStyle(node.columns));
  if (!label) Object.assign(style, uprightSize(node.style, path.length === 1));
  if (setsOwnBreaks(node)) style.textWrap = 'wrap';
  const live = linksLive(options);
  const part = partAttributes(node, path, options);
  const body = part || hasOwnLines(node) ? <ParagraphLines node={node} linkable={live} part={part} /> : <RunsView runs={node.runs} linkable={live} />;
  const hinted = !label && options.mode === 'edit' && starterLeft(node) === 'all';
  const hint = options.mode === 'edit' && !label ? emptyHint(node) : null;
  return (
    <Tag ref={ref as RefObject<HTMLHeadingElement>} {...(label ? { className: 'open-artifacts-text' } : frameOf(node, path, 'open-artifacts-text', options.builds?.get(path[0]!)))} {...tabsAttribute(node.tabs)} lang={node.lang} dir={node.dir} style={style} data-empty-hint={hint?.words} data-hovered-empty-hint={hint?.onHover || undefined}>
      {hint ? null : hinted ? <StarterHint>{body}</StarterHint> : body}
    </Tag>
  );
}

function ListView({ node, path, inBox, label }: NodeProps<ListNode> & { inBox?: boolean; label?: boolean }): ReactNode {
  const ref = useRef<HTMLElement>(null);
  const options = useRenderOptions();
  useTextFit(ref, inBox ? 'none' : fitOf(node), [node]);
  useTabStops(ref, [node]);
  const Tag = node.tag;
  const style = withItemMargin(toReactStyle(node.style, { resolveUrl: options.resolveSrc }), node.itemMargin);
  if (node.fit === 'grow') style.flexShrink = 0;
  Object.assign(style, columnsStyle(node.columns));
  const left = !label && !inBox && options.mode === 'edit' ? starterLeft(node) : null;
  const hints = left === 'all' ? node.items.map(() => true) : left;
  if (setsOwnBreaks(node)) style.textWrap = 'wrap';
  return (
    <Tag ref={ref as RefObject<never>} {...(label ? { className: 'open-artifacts-list' } : frameOf(node, path, 'open-artifacts-list', options.builds?.get(path[0]!)))} {...tabsAttribute(node.tabs)} lang={node.lang} style={style} start={node.start} reversed={node.reversed}>
      {listItems({ list: node, linkable: linksLive(options), offset: 0, around: node.style, hints, part: partAttributes(node, path, options) })}
    </Tag>
  );
}

interface ListDrawing {
  list: ListNode;
  linkable: boolean;
  /** Items of the same text box before this list. */
  offset: number;
  /** The style the list stands in. */
  around: StyleMap;
  /** The items that are still sample words, drawn faint. */
  hints?: readonly boolean[] | null;
  /** What marks each item of a list that comes in item by item. */
  part?: PartAttributes;
}

const listItems = (drawing: ListDrawing): ReactNode[] => listLevel(drawing, 0, 0, drawing.list.tag).nodes;

/**
 * Items of one kind from `start` on that sit at `level` or deeper, as `<li>`s
 * with their deeper items nested in lists, one for each stretch of one kind.
 * A skipped level is a markerless item holding the deeper lists.
 */
function listLevel(drawing: ListDrawing, start: number, level: number, kind: ListNode['tag']): { nodes: ReactNode[]; next: number } {
  const { list, linkable, offset, around, hints, part } = drawing;
  const { items } = list;
  const color = list.markerColors?.[level];
  const nodes: ReactNode[] = [];
  let i = start;
  const nested = (look?: LineLook): ReactNode[] => {
    const lists: ReactNode[] = [];
    while ((items[i]?.level ?? 0) > level) {
      const key = i;
      const Tag = nestedKind(list, i, level + 1);
      const inner = listLevel(drawing, i, level + 1, Tag);
      const style = { listStyleType: defaultMarker(Tag, level + 1), ...underItemStyle(look, list, level, around), ...toReactStyle(levelStyle(list, level + 1, Tag)) };
      lists.push(<Tag key={key} style={withItemMargin(style, list.levelMargins?.[level + 1] ?? list.itemMargin)}>{inner.nodes}</Tag>);
      i = inner.next;
    }
    return lists;
  };
  while (i < items.length) {
    const at = items[i]!.level ?? 0;
    if (at < level || (at === level && itemKind(list, items[i]) !== kind)) break;
    if (at > level) {
      nodes.push(<li key={`skip-${i}`} style={{ listStyleType: 'none', marginTop: 0, marginBottom: 0 }}>{nested()}</li>);
      continue;
    }
    const key = i;
    const look = list.lineLooks?.[key] ?? undefined;
    const marker = color ? { '--open-artifacts-marker': color } as CSSProperties : undefined;
    const font = look?.font ? undefined : list.markerFonts?.[level];
    i++;
    const words = <RunsView runs={items[key]!.runs} linkable={linkable} listed />;
    nodes.push(
      <li key={key} data-open-artifacts-item={offset + key} {...part?.(key)} data-open-artifacts-marker-font={look?.font || font ? '' : undefined} value={look?.start} style={{ ...marker, ...markerFontStyle(font), ...listItemStyle(look, lineSpaceAbove(list.lineSpaces, key)) }}>
        {hints?.[key] ? <StarterHint>{words}</StarterHint> : words}
        {nested(look)}
      </li>,
    );
  }
  return { nodes, next: i };
}

function TextBoxView({ node, path }: NodeProps<TextBoxNode>): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const options = useRenderOptions();
  useTextFit(ref, fitOf(node), [node]);
  useTabStops(ref, [node]);
  const style = toReactStyle(node.style, { resolveUrl: options.resolveSrc }) as CSSProperties & Record<string, string | number>;
  if (node.indent !== undefined) style['--open-artifacts-indent'] = `${node.indent}px`;
  if (node.fit === 'grow') style.flexShrink = 0;
  const hint = options.mode === 'edit' ? emptyHint(node) : null;
  Object.assign(style, columnsStyle(node.columns), uprightSize(node.style, path.length === 1));
  if (setsOwnBreaks(node)) style.textWrap = 'wrap';
  // Items are numbered across the box's lists, as comments count them.
  let items = 0;
  const firstItem = node.blocks.map((block) => {
    const first = items;
    if (block.kind === 'list') items += block.items.length;
    return first;
  });
  const part = partAttributes(node, path, options);
  const firstPart = node.blocks.map((_, i) => node.blocks.slice(0, i).reduce((sum, block) => sum + (block.kind === 'list' ? block.items.length : 1), 0));
  return (
    <div ref={ref} {...frameOf(node, path, 'open-artifacts-textbox', options.builds?.get(path[0]!))} {...tabsAttribute(node.tabs)} lang={node.lang} dir={node.dir} style={style} data-hovered-empty-hint={hint?.onHover || undefined}>
      {boxBlocks(node).map(({ block, space }, i) => {
        const blockStyle = toReactStyle(block.style);
        if (space) blockStyle.marginTop = fitted(`${space}px`);
        if (block.kind === 'text') {
          const Tag = block.tag;
          return (
            <Tag key={i} data-open-artifacts-block={i} {...part?.(firstPart[i]!)} style={blockStyle} data-empty-hint={i === 0 ? hint?.words : undefined}>
              {hint && i === 0 ? null : hasOwnLines(block) ? <ParagraphLines node={block} linkable={linksLive(options)} around={node.style} /> : <RunsView runs={block.runs} linkable={linksLive(options)} />}
            </Tag>
          );
        }
        const Tag = block.tag;
        return (
          <Tag key={i} data-open-artifacts-block={i} style={blockStyle}>
            {listItems({ list: block, linkable: linksLive(options), offset: firstItem[i]!, around: { ...node.style, ...block.style }, part: part && ((item) => part(firstPart[i]! + item)) })}
          </Tag>
        );
      })}
    </div>
  );
}

/** A grid of table cells as it is drawn: each cell runs its color under its equal neighbor. */
function withSeams(grid: BoxNode, rtl: boolean): BoxNode {
  if (!grid.wasTable) return grid;
  const seams = seamShadows(grid, rtl);
  return { ...grid, children: grid.children.map((cell, i) => (seams[i] ? { ...cell, style: { ...cell.style, 'box-shadow': [cell.style['box-shadow'], seams[i]].filter(Boolean).join(', ') } } : cell)) };
}

function BoxView({ node: box, path }: NodeProps<BoxNode>): ReactNode {
  const rtl = useContext(RightToLeft);
  const node = useMemo(() => withSeams(box, rtl), [box, rtl]);
  const options = useRenderOptions();
  const style = toReactStyle(node.style, { resolveUrl: options.resolveSrc });
  const live = useContext(LiveCards);
  const draw = (box: typeof node): ReactNode => <StyledWithin style={box.style}>{inPaintOrder(box.children).map(({ child, index }) => <NodeView key={index} node={child} path={[...path, index]} />)}</StyledWithin>;
  const card = node.artifact;
  return (
    <div {...frameOf(node, path, node.group ? 'open-artifacts-box open-artifacts-group' : 'open-artifacts-box', options.builds?.get(path[0]!))} style={style}>
      {card && (options.mode === 'edit' || options.mode === 'present') ? (
        <LinkedCard card={card} node={node} path={path} presenting={options.mode === 'present'} onScreen={!options.showPart} walked={options.walkedDeck && coversSlide(node) ? options.walkedDeck : undefined} allowFrame={live && path.length === 1 && node.style.position === 'absolute'} underlined={cardTitleUnderlined(node)} draw={draw} />
      ) : draw(node)}
    </div>
  );
}

/** The `<img>` inside an image frame, placed by its crop (3- or 4-value), flip, or object-fit. */
function pictureStyle(node: ImageNode): CSSProperties {
  const fit = node.style['object-fit'] ?? 'cover';
  const flipScale = pictureFlipScale(node.flip);
  const flipCss: CSSProperties = flipScale ? { transform: `scale(${flipScale})` } : {};
  const crop = shownCrop(node);
  if (crop) {
    const { zoom, down, x, y } = crop;
    const zy = down ?? zoom;
    return {
      position: 'absolute',
      width: `${zoom * 100}%`,
      height: `${zy * 100}%`,
      left: `${(1 - zoom) * x}%`,
      top: `${(1 - zy) * y}%`,
      objectFit: down !== undefined ? 'fill' : 'cover',
      objectPosition: `${x}% ${y}%`,
      ...flipCss,
    };
  }
  return {
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    objectFit: fit as CSSProperties['objectFit'],
    objectPosition: '50% 50%',
    ...flipCss,
  };
}

function ImageView({ node, path }: NodeProps<ImageNode>): ReactNode {
  const options = useRenderOptions();
  const style = toReactStyle(node.style, { omit: new Set(['object-fit']), resolveUrl: options.resolveSrc });
  const sized = Boolean(node.style.height || node.style['aspect-ratio'] || node.style.flex || node.style['flex-grow'] || (node.style.top && node.style.bottom));
  const frame = frameOf(node, path, 'open-artifacts-img', options.builds?.get(path[0]!));
  const picture = useDrawnPicture(node.src, node.src ? options.resolveSrc(node.src) : undefined, options.mode === 'export');
  const src = picture.src;
  const key = pathKey(path);
  const isAudio = isSoundFile(node.video?.src);
  if (node.outline) {
    style.clipPath = `path("${scaleOutlinePath(node.outline, readPx(node.style.width) ?? 100, readPx(node.style.height) ?? 100)}")`;
  }
  if (node.contactShadow && !node.video) {
    const a = Math.min(0.65, (node.contactShadow / 100) * 0.55);
    const spread = Math.round(6 + (node.contactShadow / 100) * 18);
    style.boxShadow = [style.boxShadow, `0 ${Math.round(spread * 0.8)}px ${spread * 2}px -${Math.round(spread * 0.5)}px rgba(0,0,0,${a.toFixed(2)})`].filter(Boolean).join(', ');
  }
  if (node.reflection && !node.video) {
    const opacity = (node.reflection / 100) * 0.65;
    (style as Record<string, unknown>).WebkitBoxReflect = `below 4px linear-gradient(transparent 40%, rgba(0,0,0,${opacity.toFixed(2)}))`;
  }
  const notShown = hasNoVisibleContent(node);
  let media: ReactNode;
  if (node.video && options.mode === 'present') {
    media = <ClipView node={node} clipKey={key} poster={src} onPosterLoad={picture.onLoad} />;
  } else if (isAudio) {
    media = (
      <span className="open-artifacts-clip-play" aria-hidden>
        <span className="open-artifacts-clip-button" style={{ opacity: node.video?.hidden && options.mode === 'present' ? 0 : 1 }}>
          <Volume2 />
        </span>
      </span>
    );
  } else if (src) {
    media = <img loading={options.lazyImages ? 'lazy' : undefined} src={src} onLoad={picture.onLoad} alt={node.alt ?? ''} draggable={false} style={sized ? pictureStyle(node) : { width: '100%', height: 'auto', position: 'static', ...(node.flip ? { transform: `scale(${pictureFlipScale(node.flip)})` } : {}) }} />;
  } else if (node.video?.link) {
    const thumb = videoThumbnailUrl(node.video.link);
    media = thumb ? <img src={thumb} alt={node.alt ?? ''} draggable={false} style={pictureStyle(node)} /> : <MediaPlaceholder video />;
  } else if ((options.mode === 'edit' || (options.mode === 'thumb' && !notShown)) && !style.background && !style.backgroundColor && !style.backgroundImage) {
    media = <MediaPlaceholder video={Boolean(node.video)} />;
  }
  if (notShown) {
    // Only the editor gives an unsized frame room, so that it can be picked.
    if (!sized && options.mode === 'edit') Object.assign(style, { minWidth: 120, minHeight: 80 });
  } else if (!sized && !style.height && !src) style.height = isAudio ? 64 : 240;
  return (
    <div {...frame} style={style} role={node.alt ? (node.video && options.mode === 'present' ? 'group' : 'img') : undefined} aria-label={node.alt || undefined}>
      {media}
      {/* A video reads as one in the editor and in thumbnails: a play sign over its poster. */}
      {node.video && !isAudio && (options.mode === 'edit' || options.mode === 'thumb') ? <ClipSign small={options.mode === 'thumb'} /> : null}
    </div>
  );
}

/** A visible stand-in for an empty picture or video frame while editing. */
function MediaPlaceholder({ video }: { video?: boolean }): ReactNode {
  return <span className="open-artifacts-media-empty">{video && <Video size={64} strokeWidth={1.5} />}</span>;
}

/**
 * A clip while presenting. An uploaded clip plays in place with its controls (after its delay, or once clicked when
 * it waits for a click). A hosted video shows its poster and the play button, and loads the provider's player,
 * playing, once clicked.
 */
function ClipView({ node, clipKey, poster, onPosterLoad }: { node: ImageNode; clipKey: string; poster?: string; onPosterLoad?: DrawnPicture['onLoad'] }): ReactNode {
  const options = useRenderOptions();
  const video = node.video!;
  const [clicked, setClicked] = useState(false);
  const started = clicked || Boolean(options.startedClips?.has(clipKey));
  const waiting = (video.startOnClick || Boolean(video.link)) && !started;
  const [delayed, setDelayed] = useState(Boolean(video.delay) && !video.startOnClick && !video.link);
  useEffect(() => {
    if (!delayed || !video.delay) return;
    const timer = setTimeout(() => setDelayed(false), video.delay * 1000);
    return () => clearTimeout(timer);
  }, [delayed, video.delay]);
  // A clip past its wait still needs a free slot: it shows its poster until one opens.
  const slot = useClipSlot(!waiting && !delayed);
  const still = poster ?? (video.link ? videoThumbnailUrl(video.link) ?? undefined : undefined);
  if (waiting || delayed || !slot) {
    return (
      <>
        {still ? <img src={still} onLoad={onPosterLoad} alt="" style={pictureStyle(node)} /> : null}
        {waiting ? (
          <ClipPlayButton
            label={isSoundFile(video.src) ? soundButtonLabel(true, node.alt) : undefined}
            waiting
            after={video.after}
            onPlay={() => {
              setClicked(true);
              options.onStartClip?.(clipKey);
            }}
          />
        ) : null}
      </>
    );
  }
  if (video.src) {
    return (
      <ClipPlayer
        src={options.resolveSrc(video.src)}
        poster={poster}
        sound={Boolean(video.sound)}
        loop={video.loop !== false}
        audio={isSoundFile(video.src)}
        alt={node.alt}
        hidden={Boolean(video.hidden)}
        trim={video.trim}
        style={pictureStyle(node)}
      />
    );
  }
  const url = video.link ? videoEmbedUrl(video.link, typeof location === 'undefined' ? undefined : location.origin) : null;
  if (!url) return null;
  return (
    <iframe
      src={autoplayUrl(url)}
      title={node.alt || uiText('Video')}
      allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
      // The provider needs the page's origin to play an embed (YouTube refuses one with no Referer); the page's own
      // policy sends none across origins. The path, which holds the page's token, still stays here.
      referrerPolicy="strict-origin-when-cross-origin"
      sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 0 }}
    />
  );
}

/** A player URL that starts playing as it loads (the viewer has just clicked play). */
function autoplayUrl(url: string): string {
  if (/[?&#]autoplay=1\b/.test(url)) return url;
  const hash = url.indexOf('#');
  const [base, fragment] = hash < 0 ? [url, ''] : [url.slice(0, hash), url.slice(hash)];
  return `${base}${base.includes('?') ? '&' : '?'}autoplay=1${fragment}`;
}

/** A still picture of a cell. It takes no clicks: they are the cell's. */
function CellPictureView({ picture }: { picture: CellPicture }): ReactNode {
  const options = useRenderOptions();
  const style = toReactStyle(picture.style, { omit: new Set(['object-fit']), resolveUrl: options.resolveSrc });
  const { width, height } = picture.style;
  // One without a size grows with the words, which the fit scales already.
  const frame: CSSProperties = { display: 'flex', flex: 'none', maxWidth: '100%', pointerEvents: 'none', ...((width || height) && { zoom: 'var(--open-artifacts-fit, 1)' }) };
  let drawn: ReactNode;
  if (picture.kind === 'icon') {
    drawn = <div role="img" aria-label={picture.ariaLabel ?? picture.name} style={{ display: 'flex', width: '1em', height: '1em', ...style }}><IconGlyph name={picture.name} /></div>;
  } else if (picture.kind === 'svg') {
    const html = guardSmil(picture.markup, false).replace(/^<svg/i, () => `<svg style="${cssText(picture.style).replace(/"/g, '&quot;')}"${svgDescription(picture, true)}`);
    drawn = <div style={{ display: 'flex', maxWidth: '100%' }} dangerouslySetInnerHTML={{ __html: html }} />;
  } else {
    const src = picture.src ? options.resolveSrc(picture.src) : undefined;
    const framed = Boolean(height && (width || picture.style['aspect-ratio'])) || Boolean(width && picture.style['aspect-ratio']);
    const size: CSSProperties = width || height ? {} : { height: picture.src?.startsWith('data:image/svg') ? '1em' : '2em' };
    const flip = picture.flip ? { transform: `scale(${pictureFlipScale(picture.flip)})` } : {};
    const image = (look: CSSProperties): ReactNode => <img loading={options.lazyImages ? 'lazy' : undefined} src={src} alt={picture.alt ?? ''} draggable={false} style={look} />;
    if (framed) drawn = <div style={{ position: 'relative', overflow: 'hidden', maxWidth: '100%', ...style }}>{image(pictureStyle(picture))}</div>;
    else drawn = image({ display: 'block', maxWidth: '100%', ...size, ...style, ...flip });
  }
  return <div dir="ltr" data-open-artifacts-cell-picture="" style={frame}>{drawn}</div>;
}

/** What a table cell holds: its words between the pictures before and after them. `words` stands in for the words while they are typed. */
export function CellBody({ cell, style, words }: { cell: TableCell; style: StyleMap; words?: ReactNode }): ReactNode {
  const linkable = linksLive(useRenderOptions());
  const rtl = cellReadsRtl(cell, style, useContext(RightToLeft));
  const side = cellSide(style['text-align'], rtl);
  const empty = !cell.runs.some((run) => run.text);
  const lines = cellLines(cell, style);
  const text = words ?? (lines ? <CellLines lines={lines} side={side} rtl={rtl} linkable={linkable} /> : <RunsView runs={cell.runs} linkable={linkable} />);
  const { before = [], after = [] } = cell;
  if (before.length + after.length === 0) return text;
  const wordless = empty && words === undefined;
  const stacked = Boolean(cell.stacked) && !wordless;
  const justifyContent = side === 'justify' ? 'flex-start' : side;
  const row = (pictures: readonly CellPicture[]): ReactNode => {
    const drawn = pictures.map((picture, i) => <CellPictureView key={i} picture={picture} />);
    if (drawn.length <= (stacked ? 0 : 1)) return drawn;
    return <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent, gap: 'inherit', maxWidth: '100%' }}>{drawn}</div>;
  };
  return (
    <div style={{ display: 'flex', gap: '0.3em', ...(stacked ? { flexDirection: 'column' } : { flexFlow: 'row var(--beside-wrap, nowrap)', alignItems: 'center', justifyContent }) }}>
      {row(before)}
      {wordless ? null : <div data-open-artifacts-cell-words="" style={{ maxWidth: '100%', ...(!stacked && { minWidth: 'min-content', flexShrink: 1e9 }) }}>{text}</div>}
      {row(after)}
    </div>
  );
}

/** The lines of a cell, each with its own side, indent, marker and room above. */
export function CellLines({ lines, side, rtl, linkable }: { lines: readonly DrawnLine[]; side: CellSide; rtl: boolean; linkable: boolean }): ReactNode {
  const List = isNumbered(lines) ? 'ol' : 'ul';
  return (
    <List role={lines.some((line) => line.marker) ? undefined : 'none'} style={{ margin: 0, padding: 0 }}>
      {lines.map((line, i) => (
        <li key={i} role={line.marker ? undefined : 'none'} value={line.marker?.number} data-open-artifacts-marker-font={line.look?.font ? '' : undefined} style={cellLineStyle(line, side, rtl)}>
          <RunsView runs={line.runs} linkable={linkable} />
        </li>
      ))}
    </List>
  );
}

function TableView({ node, path }: NodeProps<TableNode>): ReactNode {
  const rtl = useContext(RightToLeft);
  const styles = tableCellStyles(node);
  const ref = useRef<HTMLDivElement>(null);
  const options = useRenderOptions();
  useColumnFit(ref, node);
  useTextFit(ref, node.fit, [node]);
  const style = toReactStyle(node.style, { resolveUrl: options.resolveSrc });
  if (node.fit === 'grow') style.flexShrink = 0;
  return (
    <div ref={ref} {...frameOf(node, path, 'open-artifacts-tablebox', options.builds?.get(path[0]!))} style={style}>
      <table className="open-artifacts-table" data-cells={node.ownCells ? '' : undefined}>
        {node.colWidths?.length ? (
          <colgroup>
            {node.colWidths.map((w, i) => (
              <col key={i} style={{ width: w }} />
            ))}
          </colgroup>
        ) : null}
        <tbody>
          {node.rows.map((row, r) => {
            const rowStyle = toReactStyle(row.style);
            if (row.height) rowStyle.height = row.height;
            return (
              <tr key={r} style={rowStyle}>
                {row.cells.map((cell, c) => {
                  if (cell.covered) return null;
                  const Cell = cell.tag;
                  const look = styles(r, c);
                  const reads = cellReadsRtl(cell, look, rtl);
                  return (
                    <Cell
                      key={c}
                      colSpan={cell.colspan && cell.colspan > 1 ? cell.colspan : undefined}
                      rowSpan={cell.rowspan && cell.rowspan > 1 ? cell.rowspan : undefined}
                      data-open-artifacts-cell={`${r}:${c}`}
                      dir={reads === rtl ? undefined : 'rtl'}
                      style={cellBoxStyle(look, reads)}
                    >
                      <CellBody cell={cell} style={look} />
                    </Cell>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SvgView({ node, path }: NodeProps<SvgNode>): ReactNode {
  const options = useRenderOptions();
  const frame = frameOf(node, path, 'open-artifacts-svg', options.builds?.get(path[0]!));
  const html = useMemo(() => {
    const anchor = node.id ? ` data-slide-anchor="${node.id}"` : '';
    const attrs = `${anchor} data-open-artifacts-path="${frame['data-open-artifacts-path']}" data-open-artifacts-kind="svg"${frame.className ? ` class="${frame.className}"` : ''} style="${cssText(node.style).replace(/"/g, '&quot;')}"`;
    // SMIL plays only when presenting, with motion allowed and nothing flashing.
    const play = options.mode === 'present' && !(typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
    const drawing = withSvgPictures(node.markup, options.resolveSrc);
    return guardSmil(drawing, play).replace(/^<svg/i, () => `<svg${attrs}${svgDescription(node, true)}`);
  }, [node, frame['data-open-artifacts-path'], frame.className, options.mode, options.resolveSrc]);
  return <span className="open-artifacts-contents" dangerouslySetInnerHTML={{ __html: html }} />;
}

const Backdrop = createContext<string | undefined>(undefined);
/** Whether the slide reads from right to left. */
export const RightToLeft = createContext(false);

const INSETS: Partial<Record<ShapeNode['shape'], string>> = {
  diamond: '22%', ellipse: '14%',
  'arrow-left': '25% 4% 25% 20%', 'arrow-right': '25% 20% 25% 4%',
  'arrow-up': '20% 25% 4%', 'arrow-down': '4% 25% 20%',
};

function ShapeView({ node, path, editor }: NodeProps<ShapeNode> & { editor?: ReactNode }): ReactNode {
  const options = useRenderOptions();
  const frame = frameOf(node, path, 'open-artifacts-shape', options.builds?.get(path[0]!));
  const shape = node.shape;
  const background = useContext(Backdrop);
  const label = node.label;
  const content = editor ?? (label?.kind === 'text' ? <TextView node={label} path={path} label /> :
    label?.kind === 'list' ? <ListView node={label} path={path} label /> : null);
  const insetCss = node.textInset
    ? `${node.textInset.top}% ${node.textInset.right}% ${node.textInset.bottom}% ${node.textInset.left}%`
    : INSETS[shape] ?? '6%';
  // The label is as high as its words: the room around it says where they stand.
  const stands = label?.style['align-content'];
  const words = content ? (
    <div data-shape-label style={{ position: 'absolute', inset: insetCss, display: 'flex', justifyContent: stands === 'start' || stands === 'end' ? `flex-${stands}` : 'center', flexDirection: 'column', color: shapeInk(node.style.background, background) }}>
      {content}
    </div>
  ) : null;
  if (!node.outline && (shape === 'rect' || shape === 'rounded' || shape === 'ellipse')) {
    const style = toReactStyle({ ...gradientBoxSize(node), ...node.style });
    if (shape === 'ellipse') style.borderRadius = '50%';
    else if (shape === 'rounded' && !node.style['border-radius']) style.borderRadius = 24;
    if (words) style.position ??= 'relative';
    return <div {...frame} aria-label={node.ariaLabel} style={style}>{words}</div>;
  }
  const stroke = parseStroke(node.style.border);
  const filters = [node.style.filter, dropShadows(node.style['box-shadow'])].filter(Boolean).join(' ');
  const style = toReactStyle(node.style, { omit: new Set(['background', 'border', 'border-radius', 'box-shadow', 'filter']) });
  if (filters) style.filter = filters;
  style.overflow = 'visible';
  if (shape === 'line' && !node.outline) {
    const color = stroke?.color ?? node.style.background ?? 'currentColor';
    const width = stroke?.width ?? 2;
    return (
      <svg {...frame} aria-label={node.ariaLabel} style={style} viewBox="0 0 100 100" preserveAspectRatio="none">
        <line x1="0" y1="50" x2="100" y2="50" stroke={color} strokeWidth={width} vectorEffect="non-scaling-stroke" strokeDasharray={dashArray(stroke?.line, width, node.dash)} strokeLinecap={shaftCap(node.dash)} />
      </svg>
    );
  }
  const gradient = shapeGradientPaint(node);
  const layered = words !== null || gradient !== null;
  const fill = gradient ? 'none' : node.style.background ?? 'none';
  const glyph = (
    <svg {...(layered ? { 'data-shape-face': '' } : frame)} aria-label={!layered ? node.ariaLabel : undefined} style={layered ? { position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible' } : style} viewBox="0 0 100 100" preserveAspectRatio="none">
      {node.outline ? (
        <path
          d={node.outline}
          fill={fill}
          stroke={stroke?.color}
          strokeWidth={stroke?.width}
          strokeDasharray={stroke ? dashArray(stroke.line, stroke.width, node.dash) : undefined}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      ) : (
        <polygon
          points={SHAPE_POLYGONS[shape] ?? ''}
          fill={fill}
          stroke={stroke?.color}
          strokeWidth={stroke?.width}
          strokeDasharray={stroke ? dashArray(stroke.line, stroke.width, node.dash) : undefined}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      )}
      {node.shades?.map((s, i) => (
        <path
          key={`sh-${i}`}
          d={s.path}
          fill={s.alpha >= 0 ? `rgba(255,255,255,${Math.min(1, s.alpha)})` : `rgba(0,0,0,${Math.min(1, -s.alpha)})`}
        />
      ))}
      {node.lines?.map((d, i) => (
        <path
          key={`ln-${i}`}
          d={d}
          fill="none"
          stroke={stroke?.color ?? 'currentColor'}
          strokeWidth={stroke?.width ?? 1}
          strokeDasharray={stroke ? dashArray(stroke.line, stroke.width, node.dash) : undefined}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
  if (!layered) return glyph;
  style.position ??= 'relative';
  return <div {...frame} aria-label={node.ariaLabel} style={style}>{gradient ? <div data-shape-paint="" style={gradient} /> : null}{glyph}{words}</div>;
}

/** An icon in the size of the box around it and the ink of its words. */
function IconGlyph({ name }: Pick<IconNode, 'name'>): ReactNode {
  const Glyph = ICON_GLYPHS[name];
  return <Glyph width="100%" height="100%" strokeWidth={2} aria-hidden />;
}

function IconView({ node, path }: NodeProps<IconNode>): ReactNode {
  const options = useRenderOptions();
  const style = toReactStyle(node.style, { resolveUrl: options.resolveSrc });
  if (!node.style.width) style.width = 64;
  if (!node.style.height) style.height = 64;
  return (
    <div {...frameOf(node, path, 'open-artifacts-icon', options.builds?.get(path[0]!))} role={node.ariaLabel ? 'img' : undefined} aria-label={node.ariaLabel} style={style}>
      <IconGlyph name={node.name} />
    </div>
  );
}

function ConnectorView({ node, path }: NodeProps<ConnectorNode>): ReactNode {
  const options = useRenderOptions();
  const ref = useRef<SVGSVGElement>(null);
  const size = useElementSize(ref);
  const pinned = node.points !== undefined;
  const stroke = connectorStroke(node);
  const color = node.style.color ?? 'currentColor';
  const style: CSSProperties = pinned
    ? { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' }
    : { ...toReactStyle(node.style, { omit: new Set(['color', 'border-width', 'border-style']) }), display: 'block', overflow: 'visible' };
  if (!pinned && !node.style.width && !node.style.flex && !node.style['flex-grow']) style.width = 96;
  if (!pinned && !node.style.height) style.height = 2 * Math.max(4, Math.ceil(2.2 * stroke) + 1);
  if (node.style.opacity) style.opacity = Number(node.style.opacity);
  const w = size?.w ?? 0;
  const h = size?.h ?? 0;
  const drawn = useDrawnConnector(ref, node, w, h);
  const geometry = w > 0 || h > 0 || pinned ? connectorGeometry(drawn, w, h) : null;
  return (
    <svg ref={ref} {...frameOf(node, path, 'open-artifacts-connector', options.builds?.get(path[0]!))} style={style} viewBox={`0 0 ${Math.max(w, 1)} ${Math.max(h, 1)}`} preserveAspectRatio="none">
      {geometry ? (
        <>
          <path d={connectorData(geometry)} fill="none" stroke="transparent" strokeWidth={Math.max(16, stroke + 12)} style={{ pointerEvents: options.mode === 'edit' ? 'stroke' : 'none' }} />
          <path
            d={connectorData(geometry, stroke, node.headSize)}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap={shaftCap(node.dash)}
            strokeLinejoin="round"
            strokeDasharray={dashArray(node.style['border-style'], stroke, node.dash)}
          />
          {geometry.heads.map((head, i) => {
            if (head.kind === 'dot') {
              const dot = dotHead(head, stroke, node.headSize);
              return <ellipse key={i} cx={head.tip[0]} cy={head.tip[1]} rx={dot.along} ry={dot.across} transform={`rotate(${dot.angle} ${head.tip[0]} ${head.tip[1]})`} fill={color} />;
            }
            if (head.kind === 'diamond') {
              return <path key={i} d={diamondHeadPath(head, stroke, node.headSize)} fill={color} />;
            }
            const [a, b] = headWings(head, stroke, node.headSize);
            const d = polylineData([a, head.tip, b]);
            return head.kind === 'open' ? (
              <path key={i} d={d} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" />
            ) : (
              <path key={i} d={`${d} Z`} fill={color} />
            );
          })}
        </>
      ) : null}
    </svg>
  );
}

/** How high a chart is that says nothing about it, px. */
const UNSIZED_CHART_HEIGHT = 480;

/** The styles around an element, from the slide inwards. */
const StyleChain = createContext<readonly StyleMap[]>([]);

function StyledWithin({ style, children }: { style: StyleMap; children: ReactNode }): ReactNode {
  const around = useContext(StyleChain);
  const chain = useMemo(() => [...around, style], [around, style]);
  return <StyleChain.Provider value={chain}>{children}</StyleChain.Provider>;
}

function ChartView({ node, path }: NodeProps<ChartNode>): ReactNode {
  const options = useRenderOptions();
  const room = useRef<HTMLDivElement>(null);
  const size = useElementSize(room);
  const around = useContext(StyleChain);
  const look = useMemo(() => chartLook([...around, node.style]), [around, node.style]);
  const { chart, alt } = node;
  const drawing: ChartDrawingProps = {
    chart,
    room,
    look,
    padding: node.style.padding,
    family: node.style['font-family'],
    width: size?.w || readPx(node.style.width) || 720,
    height: size?.h || readPx(node.style.height) || UNSIZED_CHART_HEIGHT,
    locale: options.lang,
  };
  return (
    <div
      {...frameOf(node, path, 'open-artifacts-chart', options.builds?.get(path[0]!))}
      style={{ position: 'relative', ...toReactStyle(node.style, { resolveUrl: options.resolveSrc }) }}
      role="img"
      aria-label={chartInWords(chart, chartKindName(chartDisplayKind(chart)), alt, options.lang)}
    >
      <div style={{ height: UNSIZED_CHART_HEIGHT, maxHeight: '100%' }} />
      {options.drawChart ? options.drawChart(drawing, path) : <ChartDrawing {...drawing} />}
    </div>
  );
}

function EmbedPicture({ of }: { of: string | HTMLCanvasElement }): ReactNode {
  const holder = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (typeof of !== 'string') holder.current?.replaceChildren(of);
  }, [of]);
  const fill = { width: '100%', height: '100%', display: 'block' };
  return typeof of === 'string' ? <img src={of} alt="" style={fill} /> : <div ref={holder} style={fill} />;
}

function EmbedView({ node, path }: NodeProps<EmbedNode>): ReactNode {
  const options = useRenderOptions();
  const storeSceneJs = useDeck((s) => s.sceneJs);
  const frame = frameOf(node, path, 'open-artifacts-embed', options.builds?.get(path[0]!));
  const style = toReactStyle(node.style);
  const holder = useRef<HTMLDivElement>(null);
  const picture = options.embedPictures?.get(pathKey(path));
  const pictured = options.mode === 'thumb' || options.mode === 'export' || options.showWindow === true;
  const takesFocus = useFocusTakers((s) => !pictured && s.pages.size > 0 && s.pages.has(embedDocument(node.html, { live: true })));
  const still = pictured || takesFocus;
  const capture = options.mode === 'thumb' || options.captureEmbeds === true || options.showWindow === true || takesFocus;
  const page = useRef<HTMLIFrameElement>(null);
  const stillRef = useRef<EmbedStill>(null);
  const state = embedState(node, options.step, options.restingStep);
  const tell = useCallback(() => {
    if (state) page.current?.contentWindow?.postMessage(state, '*');
  }, [state?.step, state?.scene]);
  useEffect(tell, [tell]);
  useLayoutEffect(() => {
    if (node.scene || !capture || !holder.current) return;
    const mounted = mountEmbedStill(holder.current, node, state, options.stillsInTurn ? options.slideId : undefined);
    stillRef.current = mounted;
    return () => {
      stillRef.current = null;
      mounted.stop();
    };
  }, [capture, node]);
  useLayoutEffect(() => stillRef.current?.show(state), [state?.step, state?.scene]);
  if (options.embedPictures) return picture ? <div {...frame} style={{ ...style, overflow: 'hidden' }}><EmbedPicture of={picture} /></div> : null;
  if (node.scene) {
    return (
      <CodeStage
        node={node}
        slideId={options.slideId ?? ''}
        sceneJs={options.sceneJs ?? storeSceneJs}
        arrival={options.sceneArrival}
        paused={options.scenePaused}
        notes={options.sceneNotes}
        mode={options.showWindow ? 'thumb' : options.mode}
        style={style}
        frameProps={frame}
      />
    );
  }
  if (still) {
    return <div ref={holder} {...frame} style={takesFocus ? { ...style, pointerEvents: 'none' } : style} className={`${frame.className ?? ''} open-artifacts-embed-still`} />;
  }
  return (
    <iframe
      {...frame}
      ref={page}
      onLoad={tell}
      title={node.ariaLabel || uiText('Embedded page')}
      sandbox="allow-scripts"
      srcDoc={embedDocument(node.html, { live: true })}
      style={{ ...style, pointerEvents: 'none' }}
      tabIndex={-1}
    />
  );
}

function RuleView({ node, path }: NodeProps<Extract<SlideNode, { kind: 'rule' }>>): ReactNode {
  const options = useRenderOptions();
  return <hr {...frameOf(node, path, 'open-artifacts-rule', options.builds?.get(path[0]!))} style={toReactStyle(node.style)} />;
}

/** Draws any node (or the editor's override of it). */
export const NodeView = memo(function NodeView({ node, path }: NodeProps): ReactNode {
  const options = useRenderOptions();
  const replaced = options.override?.(node, path);
  if (replaced !== undefined) return node.kind === 'shape' ? <ShapeView node={node} path={path} editor={replaced} /> : replaced;
  switch (node.kind) {
    case 'text':
      return <TextView node={node} path={path} />;
    case 'list':
      return <ListView node={node} path={path} />;
    case 'textbox':
      return <TextBoxView node={node} path={path} />;
    case 'box':
      return <BoxView node={node} path={path} />;
    case 'image':
      return <ImageView node={node} path={path} />;
    case 'table':
      return <TableView node={node} path={path} />;
    case 'svg':
      return <SvgView node={node} path={path} />;
    case 'shape':
      return <ShapeView node={node} path={path} />;
    case 'icon':
      return <IconView node={node} path={path} />;
    case 'connector':
      return <ConnectorView node={node} path={path} />;
    case 'chart':
      return <ChartView node={node} path={path} />;
    case 'embed':
      return <EmbedView node={node} path={path} />;
    case 'rule':
      return <RuleView node={node} path={path} />;
  }
});

/* -------------------------------------------------------------------------- */
/* Slide                                                                       */
/* -------------------------------------------------------------------------- */

/** Props of {@link SlideView}. */
export interface SlideViewProps {
  slide: Slide;
  options?: RenderOptions;
  className?: string;
  style?: CSSProperties;
  /** Receives the slide's root element. */
  rootRef?: RefObject<HTMLDivElement | null>;
}

/** Path key of the flow root (the section's flow layer). */
export const FLOW_ROOT_KEY = 'flow';

/** Draws one slide at canvas size. */
export const SlideView = memo(function SlideView({ slide, options: asked = DEFAULT_OPTIONS, className, style, rootRef }: SlideViewProps): ReactNode {
  installSlideStyles();
  const resolveSrc = useSlidePictures(slide, asked.resolveSrc, { off: asked.mode === 'export' || asked.picturesAsWritten, held: asked.scenePaused });
  const options = useMemo(() => (resolveSrc === asked.resolveSrc ? asked : { ...asked, resolveSrc }), [asked, resolveSrc]);
  // One pool of playback slots per presented slide (a new slide starts empty).
  const capacity = useMemo(() => (options.mode === 'present' ? createClipCapacity() : null), [options.mode, slide.id]);
  const sectionStyle = toReactStyle(slide.style, { omit: SECTION_LAYOUT, resolveUrl: options.resolveSrc });
  const flowStyle = toReactStyle(slide.style, { only: SECTION_LAYOUT });
  const firstFlow = slide.children.findIndex((child) => !isPinned(child));
  const flowChildren: ReactNode[] = [];
  slide.children.forEach((child, i) => {
    if (!isPinned(child)) flowChildren.push(<NodeView key={i} node={child} path={[i]} />);
  });
  // Nobody reads aloud, or tabs to, what is parked beside a slide that is only shown.
  const audience = options.mode === 'present' || options.mode === 'thumb';
  const layers: ReactNode[] = [];
  inPaintOrder(slide.children).forEach(({ child, index: i }) => {
    if (options.showPart === 'ahead' && !cardAt(slide, [i])?.artifact.live) return;
    if (isPinned(child)) {
      const node = options.builds && child.timing && child.timing !== 'none'
        ? { ...child, style: { ...child.style, ...buildVariables(child.timing) } }
        : audience && restsOffSlide(child)
          ? { ...child, style: { ...child.style, visibility: 'hidden' } }
          : child;
      layers.push(<NodeView key={i} node={node} path={[i]} />);
    } else if (i === firstFlow) {
      layers.push(
        <div key={FLOW_ROOT_KEY} className="open-artifacts-flow" data-open-artifacts-path={FLOW_ROOT_KEY} style={flowStyle}>
          {flowChildren}
        </div>,
      );
    }
  });
  const resting = useMemo(() => restingStep(slide), [slide]);
  const slideOptions = useMemo<RenderOptions>(
    () => ({ ...options, slideId: slide.id, lang: slide.lang, sceneNotes: slide.notes, restingStep: resting }),
    [options, slide.id, slide.lang, slide.notes, resting],
  );
  return (
    <OptionsContext.Provider value={slideOptions}>
      <ClipCapacityContext.Provider value={capacity}>
        <div ref={rootRef} className={[SLIDE_CLASS, className].filter(Boolean).join(' ')} data-open-artifacts-slide={slide.id} data-open-artifacts-mode={options.showPart === 'ahead' ? 'ahead' : options.mode} data-spills={options.spills ? '' : undefined} lang={slide.lang} dir={slide.dir} style={{ ...sectionStyle, ...style }}>
          <LiveCards.Provider value={!options.showWindow && previewAllowed(slide)}>
            <RightToLeft.Provider value={slide.dir === 'rtl'}>
              <Backdrop.Provider value={slide.style.background}>
                <StyledWithin style={slide.style}>{layers}</StyledWithin>
              </Backdrop.Provider>
            </RightToLeft.Provider>
          </LiveCards.Provider>
        </div>
      </ClipCapacityContext.Provider>
    </OptionsContext.Provider>
  );
});
