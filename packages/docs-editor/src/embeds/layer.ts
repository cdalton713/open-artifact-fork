/**
 * Draws the artifacts shown in the page over the room their paragraphs leave for them. The frames stand beside the text,
 * not in it: a frame moved in the page loads again, and the text moves its paragraphs as it is edited.
 */
import { frameHeight } from '@openartifactsai/editor-kit/frame-height';
import type { HostToShell } from '@openartifactsai/protocol';
import type { EditorView } from 'prosemirror-view';
import { tableZoom } from '../tables/widths.ts';
import { artifactLines, askAbout, onArtifactsTold, shownArtifact } from './artifacts.ts';
import { type LiveBox, liveBox, tellsHeight } from './box.ts';
import type { LinkParagraph } from './live-paragraph.ts';
import { watchPaneRest } from './pane-rest.ts';
import { shownHeight, shownWidth, type Size } from './size.ts';

/** The most artifacts one text shows; the rest stay links. */
export const MOST_BOXES = 50;
/** Between the link and its artifact, px. */
const GAP = 6;
/** The line around an artifact, above and below what its page draws, px. */
const EDGES = 2;
/** Artifacts this near to what is on the screen are loaded, px. */
const NEAR_SCREEN = 400;
/** Of those off the screen, this many stay loaded: the ones seen last. */
const KEPT_LOADED = 12;
/** A height for an artifact that does not say one: that of a slide. */
const SHAPE = 9 / 16;
const NARROW_TOUCH = '(max-width: 480px) and (pointer: coarse)';

/** The heights artifacts asked for, for when their text is drawn again: one to read asks for its own, one to edit may not. */
const asked = new Map<string, number>();
const askedBy = (key: string, { page }: LiveBox): string => `${key} ${page}`;
let layers = 0;

export interface LiveText {
  /** Whether the person may edit the text. */
  editable(): boolean;
  /** Writes an artifact's size. */
  resize(line: LinkParagraph, size: Partial<Size>): void;
  /** The person went into the artifact of a paragraph. */
  entered(line: LinkParagraph): void;
  /** The person came back out by the keyboard. */
  left(frame: HTMLIFrameElement): void;
  undo(): void;
  redo(): void;
}

export interface LiveLayer {
  /** The text is another one now. */
  update(): void;
  destroy(): void;
}

export function liveLayer(view: EditorView, text: LiveText): LiveLayer {
  const host = view.dom.parentElement!;
  const id = String(layers += 1);
  const layer = document.createElement('div');
  layer.className = 'live-embeds';
  const rooms = document.createElement('style');
  layer.append(rooms);
  host.dataset.liveEmbeds = id;
  host.append(layer);

  const boxes = new Map<string, LiveBox>();
  const drawn = new WeakMap<LiveBox, { size: Size; widest: number; natural: number }>();
  let lines: readonly LinkParagraph[] = [];
  /** Off the screen or on it, the latest seen last. */
  const seen = new Set<LiveBox>();
  const onScreen = new Set<LiveBox>();
  const pane = view.dom.closest('[data-doc-scroll]');
  const rest = pane && watchPaneRest(pane);
  /** Heights said while the text scrolls: drawn at once, they would leave a scroll to a place short of it. */
  const said = new Map<LiveBox, number | null>();
  let gone = false;
  let frame = 0;

  const lineOf = (box: LiveBox): LinkParagraph | undefined => lines.find(({ key }) => key !== null && boxes.get(key) === box);
  const boxOf = (page: Element | null): LiveBox | undefined => (page ? [...boxes.values()].find(box => box.frame === page) : undefined);

  const place = (): void => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (gone || (!boxes.size && !rooms.textContent)) return;
    const spots = lines.flatMap(line => {
      const box = line.key === null ? undefined : boxes.get(line.key);
      const dom = box && view.nodeDOM(line.pos);
      if (!box || !(dom instanceof HTMLElement)) return [];
      box.element.hidden = dom.getClientRects().length === 0;
      return box.element.hidden ? [] : [{ line, box, dom }];
    });
    const rules = spots.map(({ line, box, dom }) => {
      const style = getComputedStyle(dom);
      const widest = Math.floor(dom.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
      const natural = box.natural ?? frameHeight({ width: widest, shape: SHAPE, screenHeight: screen.availHeight });
      const [width, height] = line.link.live!;
      const size = { width: shownWidth(box.tried?.width ?? width, widest), height: shownHeight(box.tried?.height ?? height, natural) };
      drawn.set(box, { size, widest, natural });
      return `[data-live-embeds="${id}"] [data-live-embed="${CSS.escape(line.key!)}"]{padding-bottom:calc(${size.height + GAP}px + ${dom.style.paddingBottom || '0px'})!important}`;
    });
    const css = rules.length ? `@media screen{${rules.join('')}}` : '';
    if (rooms.textContent !== css) rooms.textContent = css;
    const zoom = tableZoom(view);
    const from = layer.getBoundingClientRect();
    const rects = spots.map(({ box, dom }) => {
      const rect = dom.getBoundingClientRect();
      const style = getComputedStyle(dom);
      const { size } = drawn.get(box)!;
      const after = parseFloat(style.paddingBottom) - size.height - GAP;
      return { box, size, left: (rect.left - from.left) / zoom + dom.clientLeft + parseFloat(style.paddingLeft), top: (rect.bottom - from.top) / zoom - after - size.height };
    });
    for (const { box, size, left, top } of rects) {
      Object.assign(box.element.style, { left: `${left}px`, top: `${top}px`, width: `${size.width}px`, height: `${size.height}px` });
      box.tell();
    }
  };
  const placeSoon = (): void => { frame ||= requestAnimationFrame(place); };

  const near = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      const box = [...boxes.values()].find(({ element }) => element === target);
      if (!box) continue;
      seen.delete(box);
      seen.add(box);
      if (isIntersecting) {
        onScreen.add(box);
        box.load();
      } else onScreen.delete(box);
    }
    const off = [...seen].filter(box => box.frame && !onScreen.has(box));
    for (const box of off.slice(0, Math.max(0, off.length - KEPT_LOADED))) if (box.frame !== document.activeElement) box.unload();
  }, { root: pane, rootMargin: `${NEAR_SCREEN}px 0px` });

  const addBox = (key: string): LiveBox => {
    const box: LiveBox = liveBox({
      sized: {
        size: () => drawn.get(box)!.size,
        room: () => drawn.get(box)!,
        zoom: () => tableZoom(view),
        try(size) {
          box.tried = size;
          place();
        },
        set(size) {
          const line = lineOf(box);
          if (line) text.resize(line, size);
          box.tried = null;
          place();
        },
        undo: text.undo,
        redo: text.redo,
      },
      left(frame) {
        // Nobody says so here when the person goes in while the page around this one has the keyboard.
        const line = lineOf(box);
        if (line) text.entered(line);
        text.left(frame);
      },
    });
    boxes.set(key, box);
    layer.append(box.element);
    near.observe(box.element);
    return box;
  };
  const dropBox = (key: string, box: LiveBox): void => {
    boxes.delete(key);
    near.unobserve(box.element);
    seen.delete(box);
    onScreen.delete(box);
    said.delete(box);
    box.destroy();
  };

  const sync = (): void => {
    if (gone) return;
    lines = artifactLines(view.state.doc);
    askAbout(view, lines.map(({ link }) => link));
    const editable = text.editable();
    const sizable = editable && !matchMedia(NARROW_TOUCH).matches;
    const shown = new Set<string>();
    let another = false;
    for (const { key, link } of lines) {
      if (key === null || shown.size === MOST_BOXES) continue;
      const artifact = shownArtifact(link, editable);
      if (artifact === null) continue;
      shown.add(key);
      const box = boxes.get(key) ?? addBox(key);
      another ||= !drawn.has(box);
      const { page } = box;
      box.show(artifact ?? null, sizable && artifact !== undefined);
      if (box.page !== page) {
        said.delete(box);
        box.natural = asked.get(askedBy(key, box)) ?? null;
      }
      if (onScreen.has(box)) box.load();
    }
    for (const [key, box] of boxes) {
      if (shown.has(key)) continue;
      dropBox(key, box);
      another = true;
    }
    if (another) place();
    else if (boxes.size) placeSoon();
  };

  const drawSaid = (): void => {
    for (const [key, box] of boxes) {
      const height = said.get(box);
      if (height === undefined) continue;
      box.natural = height;
      if (height === null) asked.delete(askedBy(key, box));
      else asked.set(askedBy(key, box), height);
    }
    said.clear();
    place();
  };

  const off = new AbortController();
  const { signal } = off;
  const resized = new ResizeObserver(place);
  resized.observe(view.dom);
  const untold = onArtifactsTold(() => queueMicrotask(sync));

  window.addEventListener('message', ({ source, origin, data }: MessageEvent) => {
    const message = data as { openArtifacts?: unknown; height?: unknown } | null;
    const says = message?.openArtifacts;
    if (says !== 'shell_hello' && says !== 'embed_size') return;
    for (const box of boxes.values()) {
      if (!box.frame || source !== box.frame.contentWindow || origin !== new URL(box.frame.src).origin) continue;
      if (says === 'shell_hello') {
        // A page tells its height once it knows who shows it. It is given nothing else.
        if (tellsHeight(box.frame.src)) box.frame.contentWindow!.postMessage({ openArtifacts: 'embed_input', input: null } satisfies HostToShell, origin);
        continue;
      }
      const height = message?.height;
      if (box.element.hidden || (height !== null && typeof height !== 'number')) continue;
      box.started();
      said.set(box, height === null ? null : height + EDGES);
      if (rest) rest.whenAtRest(drawSaid);
      else drawSaid();
    }
  }, { signal });

  // While an edge or a selection is dragged, or something is dragged over the page, the frames let the pointer through.
  const passive = (on: boolean) => () => { layer.toggleAttribute('data-passive', on); };
  document.addEventListener('pointerdown', passive(true), { signal, capture: true });
  for (const end of ['pointerup', 'pointercancel', 'drop', 'dragend']) document.addEventListener(end, passive(false), { signal, capture: true });
  document.addEventListener('dragenter', passive(true), { signal, capture: true });
  document.addEventListener('dragleave', ({ relatedTarget }) => { if (!relatedTarget) passive(false)(); }, { signal, capture: true });
  window.addEventListener('blur', () => {
    passive(false)();
    setTimeout(() => {
      const box = gone ? undefined : boxOf(document.activeElement);
      const line = box && lineOf(box);
      if (line) text.entered(line);
    });
  }, { signal });

  sync();
  return {
    update: sync,
    destroy() {
      gone = true;
      cancelAnimationFrame(frame);
      off.abort();
      resized.disconnect();
      near.disconnect();
      untold();
      rest?.stop();
      askAbout(view, []);
      for (const [key, box] of boxes) dropBox(key, box);
      layer.remove();
      delete host.dataset.liveEmbeds;
    },
  };
}
