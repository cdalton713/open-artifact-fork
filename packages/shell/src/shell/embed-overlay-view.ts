/**
 * Draws the embeds of `embed-overlay.ts` in the overlay layer, a box over the Shell's page frame (`Stage.tsx`).
 *
 * Each embed is a clip box at the part of the element that shows, holding the embed box at the element's own box: a
 * 1 px border, 12 px corners, the framed Shell over a 44 px footer with the artifact's kind, its title and Open, in the
 * colours the page shows an embed in on this computer (the runtime's), light or dark as the page's background is.
 * While the embed may not take the pointer, a shield over its frame takes the press; in comment mode the whole embed
 * lets it through to the page under it.
 *
 * The clip box is also a scroll proxy. A wheel or touch scroll over an embed that cannot scroll goes on to the
 * nearest box in this document that can, never to the page, which is a frame beside the overlay, not around it. So the
 * clip box is that box: it scrolls, with no scrollbars, over a spacer {@link EMBED_SCROLL_ROOM} px larger each way,
 * and the embed box rides in a sticky wrapper at its top-left corner. What it scrolls goes to the page as it comes,
 * for the page to scroll by, and the proxy is put back to its middle when the scroll stops (or sooner, when it has
 * gone far), so it never runs out of room. Putting it back mid-scroll could cut a smooth scroll short, which is why it
 * waits.
 *
 * An embed the person used stays a moment after the page takes it away, out of sight and out of reach, so that what
 * they did there last can be saved.
 */

import type { EmbedRect } from '@openartifactsai/protocol';
import { t } from '../lib/i18n.ts';
import {
  EMBED_FOOT_HEIGHT,
  EMBED_SCROLL_MIDDLE,
  EMBED_SCROLL_ROOM,
  scrollFar,
  scrollStep,
  type EmbedDrawing,
  type OverlayView,
  type ScrollAt,
} from './embed-overlay.ts';

/** How long after its last scroll a proxy is put back to its middle, ms. */
const SCROLL_IDLE_MS = 150;
/** How long an embed the person used stays after it is taken away, ms. */
const USED_STAYS_MS = 5_000;
/** How often to look which embed has the focus, ms: focus that goes from frame to frame tells this document nothing. */
const FOCUS_LOOK_MS = 250;

const STYLE_ID = 'oa-embed-overlay-style';

const CSS = `
.oa-embed-clip {
  position: absolute; box-sizing: border-box; overflow: scroll; scrollbar-width: none; overscroll-behavior: contain;
  pointer-events: auto;
}
.oa-embed-clip::-webkit-scrollbar { display: none; }
.oa-embed-clip[data-pointer="none"] { pointer-events: none; }
.oa-embed-clip[data-shown="false"] { visibility: hidden; pointer-events: none; }
.oa-embed-spacer { position: relative; }
.oa-embed-wrap { position: sticky; top: 0; left: 0; overflow: clip; contain: paint; }
.oa-embed-box {
  --bg: #ffffff; --fg: #1f2328; --muted: #656d76; --line: rgba(31, 35, 40, 0.14); --hover: rgba(31, 35, 40, 0.06); --ring: #0969da;
  color-scheme: light; font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  position: absolute; display: flex; flex-direction: column; box-sizing: border-box; overflow: hidden;
  border: 1px solid var(--line); border-radius: 12px; background: var(--bg); color: var(--fg); text-align: start;
}
.oa-embed-box[data-scheme="dark"] {
  --bg: #1b1b1f; --fg: #e6e6e9; --muted: #9a9aa3; --line: rgba(255, 255, 255, 0.14); --hover: rgba(255, 255, 255, 0.08); --ring: #4c9aff;
  color-scheme: dark;
}
.oa-embed-frame { display: block; flex: 1 1 auto; min-height: 0; width: 100%; border: 0; background: transparent; }
.oa-embed-foot {
  flex: none; display: flex; align-items: center; gap: 8px; height: ${EMBED_FOOT_HEIGHT}px; box-sizing: border-box;
  padding: 0 8px 0 14px; border-top: 1px solid var(--line); white-space: nowrap;
}
.oa-embed-kind { flex: none; color: var(--muted); }
.oa-embed-title { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
.oa-embed-open {
  flex: none; margin-left: auto; height: 28px; padding: 0 12px; border: 1px solid var(--line); border-radius: 8px;
  background: transparent; color: inherit; font: inherit; font-weight: 500; cursor: pointer;
}
.oa-embed-open:hover { background: var(--hover); }
.oa-embed-open:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.oa-embed-shield { position: absolute; left: 0; top: 0; right: 0; bottom: ${EMBED_FOOT_HEIGHT}px; display: none; }
.oa-embed-clip[data-pointer="shield"] .oa-embed-shield { display: block; }
`;

export interface OverlayViewOptions {
  /** The overlay layer: the same box as the page frame, over it. */
  layer: HTMLElement;
  /** The page frame, while there is one. */
  contentFrame(): HTMLIFrameElement | null;
  /** A scroll went to an embed's proxy. */
  onScroll(key: string, dx: number, dy: number): void;
  /** The layer changed size. */
  onResize(): void;
}

interface Drawn {
  clip: HTMLDivElement;
  spacer: HTMLDivElement;
  wrap: HTMLDivElement;
  box: HTMLDivElement;
  frame: HTMLIFrameElement | null;
  gen: number;
  kind: HTMLSpanElement;
  title: HTMLSpanElement;
  open: HTMLButtonElement;
  openUrl: string;
  /** Laid out once: its proxy has been put at its middle. */
  placed: boolean;
  /** Where the proxy was when its scroll was last told. */
  told: ScrollAt;
  idle: ReturnType<typeof setTimeout> | undefined;
  /** The person had the focus in its frame. */
  used: boolean;
}

const px = (value: number): string => `${value}px`;

function setStyle(style: CSSStyleDeclaration, name: 'left' | 'top' | 'width' | 'height', value: number): void {
  const text = px(value);
  if (style[name] !== text) style[name] = text;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function setAttr(node: Element, name: string, value: string): void {
  if (node.getAttribute(name) !== value) node.setAttribute(name, value);
}

export function createOverlayView(options: OverlayViewOptions): OverlayView {
  const { layer } = options;
  const doc = layer.ownerDocument;
  const win = doc.defaultView;
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    doc.head.append(style);
  }
  const drawn = new Map<string, Drawn>();
  /** Those taken away that stay a moment, with what ends that. */
  const leaving = new Map<Drawn, ReturnType<typeof setTimeout>>();
  /**
   * The page frame's box in the layer, measured once until either changes size: a page that scrolls places its embeds
   * on every frame, and measuring for each would lay the Shell out again each time. The two boxes move together.
   */
  let measured: { frame: HTMLIFrameElement; at: EmbedRect } | null = null;
  const resized = win?.ResizeObserver
    ? new win.ResizeObserver(() => {
        measured = null;
        options.onResize();
      })
    : null;
  resized?.observe(layer);
  const watched = options.contentFrame();
  if (watched) resized?.observe(watched);

  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] => {
    const element = doc.createElement(tag);
    element.className = className;
    return element;
  };

  /** Puts the proxy back to its middle; the scroll that causes is measured from there, so it tells nothing. */
  function recenter(d: Drawn): void {
    clearTimeout(d.idle);
    d.idle = undefined;
    if (d.clip.scrollLeft !== EMBED_SCROLL_MIDDLE) d.clip.scrollLeft = EMBED_SCROLL_MIDDLE;
    if (d.clip.scrollTop !== EMBED_SCROLL_MIDDLE) d.clip.scrollTop = EMBED_SCROLL_MIDDLE;
    d.told = { left: d.clip.scrollLeft, top: d.clip.scrollTop };
  }

  function onScroll(key: string, d: Drawn): void {
    const at: ScrollAt = { left: d.clip.scrollLeft, top: d.clip.scrollTop };
    const step = scrollStep(d.told, at);
    d.told = at;
    if (step) options.onScroll(key, step.dx, step.dy);
    clearTimeout(d.idle);
    d.idle = undefined;
    if (scrollFar(at)) recenter(d);
    else if (at.left !== EMBED_SCROLL_MIDDLE || at.top !== EMBED_SCROLL_MIDDLE) d.idle = setTimeout(() => recenter(d), SCROLL_IDLE_MS);
  }

  const hasFocus = (d: Drawn): boolean => d.frame !== null && doc.activeElement === d.frame;
  function lookAtFocus(): void {
    for (const d of drawn.values()) if (hasFocus(d)) d.used = true;
  }
  /** Looks for it while there is an embed. */
  let looking: ReturnType<typeof setInterval> | undefined;

  /** Takes an embed out of the layer: at once, or after a moment out of reach when the person used it. */
  function takeAway(d: Drawn): void {
    clearTimeout(d.idle);
    if (hasFocus(d)) {
      d.used = true;
      d.frame?.blur();
    }
    if (!d.used || hasFocus(d)) return d.clip.remove();
    d.clip.inert = true;
    d.clip.dataset.shown = 'false';
    leaving.set(d, setTimeout(() => {
      leaving.delete(d);
      d.clip.remove();
    }, USED_STAYS_MS));
  }

  function make(key: string): Drawn {
    const clip = node('div', 'oa-embed-clip');
    const spacer = node('div', 'oa-embed-spacer');
    const wrap = node('div', 'oa-embed-wrap');
    const box = node('div', 'oa-embed-box');
    const foot = node('div', 'oa-embed-foot');
    const kind = node('span', 'oa-embed-kind');
    const title = node('span', 'oa-embed-title');
    const open = node('button', 'oa-embed-open');
    open.type = 'button';
    open.textContent = t('open');
    const shield = node('div', 'oa-embed-shield');
    foot.append(kind, title, open);
    box.append(foot, shield);
    wrap.append(box);
    spacer.append(wrap);
    clip.append(spacer);
    clip.dataset.shown = 'false';
    layer.append(clip);
    const d: Drawn = {
      clip, spacer, wrap, box, frame: null, gen: -1, kind, title, open, openUrl: '', placed: false,
      told: { left: 0, top: 0 }, idle: undefined, used: false,
    };
    // The Shell's own button: it opens the artifact in a tab of its own, and carries none of the page's say.
    open.addEventListener('click', () => void win?.open(d.openUrl, '_blank', 'noopener'));
    clip.addEventListener('scroll', () => onScroll(key, d), { passive: true });
    return d;
  }

  return {
    frameBox() {
      const frame = options.contentFrame();
      if (!frame || !frame.isConnected) return null;
      if (measured?.frame === frame) return measured.at;
      const outer = layer.getBoundingClientRect();
      const inner = frame.getBoundingClientRect();
      // Not laid out yet: measured again next time.
      if (inner.width <= 0 || inner.height <= 0) return null;
      const at: EmbedRect = {
        x: inner.left - outer.left - layer.clientLeft + frame.clientLeft,
        y: inner.top - outer.top - layer.clientTop + frame.clientTop,
        width: frame.clientWidth,
        height: frame.clientHeight,
      };
      if (resized) measured = { frame, at };
      return at;
    },

    draw(key, drawing: EmbedDrawing) {
      let d = drawn.get(key);
      if (d?.frame && d.gen !== drawing.gen) {
        takeAway(d);
        d = undefined;
      }
      if (!d) {
        d = make(key);
        drawn.set(key, d);
        looking ??= setInterval(lookAtFocus, FOCUS_LOOK_MS);
      }
      if (!d.frame) {
        const frame = node('iframe', 'oa-embed-frame');
        // No `allow` and no `sandbox`: the framed Shell is this site's own page, under its own policy.
        frame.setAttribute('referrerpolicy', 'no-referrer');
        frame.setAttribute('title', drawing.frameTitle);
        frame.setAttribute('src', drawing.src);
        d.box.prepend(frame);
        d.frame = frame;
        d.gen = drawing.gen;
      }
      const { rect, clip } = drawing;
      if (clip) {
        setStyle(d.clip.style, 'left', clip.x);
        setStyle(d.clip.style, 'top', clip.y);
        setStyle(d.clip.style, 'width', clip.width);
        setStyle(d.clip.style, 'height', clip.height);
        setStyle(d.spacer.style, 'width', clip.width + EMBED_SCROLL_ROOM);
        setStyle(d.spacer.style, 'height', clip.height + EMBED_SCROLL_ROOM);
        setStyle(d.wrap.style, 'width', clip.width);
        setStyle(d.wrap.style, 'height', clip.height);
        setStyle(d.box.style, 'left', rect.x - clip.x);
        setStyle(d.box.style, 'top', rect.y - clip.y);
        setStyle(d.box.style, 'width', rect.width);
        setStyle(d.box.style, 'height', rect.height);
      }
      // Hidden, not removed: the frame stays loaded for when the element shows again.
      d.clip.dataset.shown = clip ? 'true' : 'false';
      d.clip.dataset.pointer = drawing.pointer;
      if (clip && !d.placed) {
        d.placed = true;
        recenter(d);
      }
      d.box.dataset.scheme = drawing.scheme;
      setAttr(d.frame, 'title', drawing.frameTitle);
      setText(d.kind, drawing.kind);
      setText(d.title, drawing.title);
      setAttr(d.open, 'aria-label', t('embedOpenLabel', { title: drawing.title || drawing.kind }));
      d.openUrl = drawing.open;
    },

    remove(key) {
      const d = drawn.get(key);
      if (!d) return;
      drawn.delete(key);
      takeAway(d);
      if (drawn.size) return;
      clearInterval(looking);
      looking = undefined;
    },

    frameWindow: (key) => drawn.get(key)?.frame?.contentWindow ?? null,

    destroy() {
      resized?.disconnect();
      clearInterval(looking);
      for (const [d, timer] of leaving) {
        clearTimeout(timer);
        d.clip.remove();
      }
      leaving.clear();
      for (const d of drawn.values()) {
        clearTimeout(d.idle);
        d.clip.remove();
      }
      drawn.clear();
    },
  };
}
