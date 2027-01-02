/**
 * On a site, the embeds a page shows, drawn by the Shell over its page frame.
 *
 * A page on a site cannot frame the app origin (its content host may frame only itself, and `/a/<id>` refuses every
 * frame but the Shell's own), so the inner shell in the Shell's page frame tells the Shell what to draw and where
 * (`embed_frame`, `embed_place`, `embed_drop`, through `embedOverlayOf`), and the Shell frames the other artifact's
 * Shell itself, at the element's box, over the page. That framed Shell speaks the local embed protocol with this one
 * (`shell_hello`, `embed_size`, `embed_emit`, `embed_part` in; `host_hello` and `embed_input` out, on this origin only), and what it
 * says goes back to the inner shell as `embed_event`.
 *
 * The page placing an embed is untrusted: it chooses the box, and could show a sliver of the other artifact (a
 * button) to draw a press that carries the viewer's rights there. So an embed takes the pointer only while the part of
 * it that shows is at least {@link EMBED_MIN_WIDTH} × {@link EMBED_MIN_HEIGHT} px and has stayed in place for
 * {@link EMBED_SETTLE_MS}; otherwise a shield over its frame takes the press. The frame's address is always built
 * here, never taken from a message.
 *
 * This module keeps the embeds and decides; `embed-overlay-view.ts` draws them. Nothing here touches the DOM.
 */

import {
  EMBED_KEY,
  HOST_PROTOCOL,
  MAX_EMBEDS,
  SHELL_PARAMS,
  adoptLegacyEnvelope,
  embedOverlayOf,
  pageEmbedOf,
  shellToHostOf,
  type EmbedEvent,
  type EmbedOverlayMessage,
  type EmbedRect,
  type HostToShell,
} from '@openartifactsai/protocol';
import { t, type MessageKey } from '../lib/i18n.ts';

/** The narrowest an embed's shown part may be and still take the pointer, px. */
export const EMBED_MIN_WIDTH = 160;
/** The lowest an embed's shown part may be and still take the pointer, px. */
export const EMBED_MIN_HEIGHT = 120;
/** How long an embed keeps its shield after it shows or moves, ms. */
export const EMBED_SETTLE_MS = 500;
/** The footer under an embed's frame (kind, title, Open), px. */
export const EMBED_FOOT_HEIGHT = 44;
/** How much larger than an embed's shown part its scroll proxy is, each way, px. */
export const EMBED_SCROLL_ROOM = 4000;
/** Where the scroll proxy rests, each way, px. */
export const EMBED_SCROLL_MIDDLE = EMBED_SCROLL_ROOM / 2;
/** How far from the middle a scroll may go before the proxy is put back at once (else when the scroll stops), px. */
export const EMBED_SCROLL_RECENTER = 1000;

type FrameMessage = Extract<EmbedOverlayMessage, { openArtifacts: 'embed_frame' }>;

/** How an embed takes the pointer: `live` (its frame does), `shield` (a shield over the frame does), `none` (the page under it). */
export type EmbedPointer = 'live' | 'shield' | 'none';

/** Where an embed is in the overlay layer: its box, the part of it that shows (`null`: none), and comment mode. */
export interface EmbedAt {
  rect: EmbedRect;
  clip: EmbedRect | null;
  inert: boolean;
}

// ---- addresses

/** Where in an artifact an embed opens: its page (`path`; absent: the first) and the fragment there (`''`: none). */
export interface EmbedPlaceIn {
  part: string;
  path?: string | undefined;
}

/**
 * The address of the framed Shell for artifact `id` on `origin`: no bar, no Ask, the embed channel open, view-only
 * unless `editable`, at its place `at`, told which artifact's page shows it (`embedder`). Built here from checked parts
 * only.
 */
export function embedFrameAddress(origin: string, id: string, at: EmbedPlaceIn, editable: boolean, embedder: string | null): string {
  const url = new URL(embedOpenAddress(origin, id, at));
  url.search = `toolbar=0&ask=0&${SHELL_PARAMS.embed}=1${editable ? '' : '&open_artifacts_card=read'}`;
  if (embedder) url.searchParams.set(SHELL_PARAMS.embedder, embedder);
  if (at.path) url.searchParams.set(SHELL_PARAMS.path, at.path);
  return url.href;
}

/** The address the footer's Open button opens in a new tab: the artifact's own Shell, at the same place. */
export function embedOpenAddress(origin: string, id: string, at: EmbedPlaceIn): string {
  const url = new URL('/a/' + encodeURIComponent(id), origin);
  if (at.path) url.searchParams.set(SHELL_PARAMS.path, at.path);
  url.hash = at.part;
  return url.href;
}

const KINDS: Record<string, MessageKey> = {
  page: 'embedKindPage',
  data: 'embedKindData',
  docs: 'embedKindDocs',
  sheets: 'embedKindSheets',
  slides: 'embedKindSlides',
  design: 'embedKindDesign',
  'design-system': 'embedKindDesignSystem',
  whiteboard: 'embedKindWhiteboard',
  motion: 'embedKindMotion',
};

/** What the footer calls an artifact of `type` ("Dashboard", "Deck"…; "Artifact" for another type). */
export function embedKind(type: string): string {
  return t(Object.hasOwn(KINDS, type) ? KINDS[type]! : 'embedKindOther');
}

// ---- boxes

/** The part two boxes share; `null` when they share none (or only an edge). */
export function intersectRect(a: EmbedRect, b: EmbedRect): EmbedRect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

/**
 * An embed's box and shown part moved from the inner shell's viewport into the overlay layer, where the page frame's
 * box is `frame` (`null`: the frame is not laid out, and nothing shows). The shown part is held to the box itself and
 * to the page frame: the page names both, and must not cover the page beyond its element, nor the Shell beyond its
 * frame.
 */
export function embedLayout(rect: EmbedRect, clip: EmbedRect | null, frame: EmbedRect | null): { rect: EmbedRect; clip: EmbedRect | null } {
  const dx = frame?.x ?? 0;
  const dy = frame?.y ?? 0;
  const moved = { x: rect.x + dx, y: rect.y + dy, width: rect.width, height: rect.height };
  if (!frame || !clip) return { rect: moved, clip: null };
  const shown = intersectRect({ x: clip.x + dx, y: clip.y + dy, width: clip.width, height: clip.height }, moved);
  return { rect: moved, clip: shown && intersectRect(shown, frame) };
}

// ---- the pointer

/** Where an embed last settled: the top-left corners of its box and of its shown part. */
export interface EmbedAnchor {
  x: number;
  y: number;
  clipX: number;
  clipY: number;
}

/** What an embed's shield waits on: where it settled (`null`: it does not show) and until when, and comment mode. */
export interface EmbedSettle {
  anchor: EmbedAnchor | null;
  inert: boolean;
  /** From this time (the clock's ms) the embed may take the pointer. */
  until: number;
}

/** No settle yet: the embed has not shown. */
export const UNSETTLED: EmbedSettle = { anchor: null, inert: false, until: 0 };

/**
 * The settle after the embed is laid out at `at`, at time `now`. The wait starts again when it shows (the first time,
 * or again after none of it showed), when comment mode ends, and when the top-left corner of its box or of its shown
 * part is 1 px or more from where it last settled (counted from there, so a drift by fractions adds up). A change of
 * size alone keeps the wait as it was: an embed grows as its content does.
 */
export function settleAt(prev: EmbedSettle, at: EmbedAt, now: number): EmbedSettle {
  if (!at.clip) return { anchor: null, inert: at.inert, until: prev.until };
  const anchor: EmbedAnchor = { x: at.rect.x, y: at.rect.y, clipX: at.clip.x, clipY: at.clip.y };
  const last = prev.anchor;
  const moved = !last
    || Math.abs(last.x - anchor.x) >= 1 || Math.abs(last.y - anchor.y) >= 1
    || Math.abs(last.clipX - anchor.clipX) >= 1 || Math.abs(last.clipY - anchor.clipY) >= 1;
  if (moved || (prev.inert && !at.inert)) return { anchor, inert: at.inert, until: now + EMBED_SETTLE_MS };
  return { anchor: last, inert: at.inert, until: prev.until };
}

/** Whether an embed's shown part is large enough to take the pointer. */
export function largeEnough(clip: EmbedRect | null): boolean {
  return !!clip && clip.width >= EMBED_MIN_WIDTH && clip.height >= EMBED_MIN_HEIGHT;
}

/**
 * How the embed takes the pointer now: not at all in comment mode (a press reaches the page under it), through its
 * shield while it is too small or has not settled, else in its frame.
 */
export function embedPointer(at: EmbedAt, settle: EmbedSettle, now: number): EmbedPointer {
  if (at.inert) return 'none';
  return largeEnough(at.clip) && now >= settle.until ? 'live' : 'shield';
}

// ---- the scroll proxy

/** A scroll position of an embed's scroll proxy, px. */
export interface ScrollAt {
  left: number;
  top: number;
}

/**
 * The scroll that went to an embed's proxy between two positions, for the page to scroll by; `null` when it moved less
 * than half a px either way (as when the proxy is put back to where it was told).
 */
export function scrollStep(from: ScrollAt, to: ScrollAt): { dx: number; dy: number } | null {
  const dx = to.left - from.left;
  const dy = to.top - from.top;
  return Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 ? null : { dx, dy };
}

/** Whether the proxy is far enough from its middle to be put back now, before the scroll stops. */
export function scrollFar(at: ScrollAt): boolean {
  return Math.abs(at.left - EMBED_SCROLL_MIDDLE) > EMBED_SCROLL_RECENTER || Math.abs(at.top - EMBED_SCROLL_MIDDLE) > EMBED_SCROLL_RECENTER;
}

// ---- the overlays

/** What the view draws for one embed, in the overlay layer's coordinates. */
export interface EmbedDrawing {
  /** The framed Shell's address. */
  src: string;
  /** Counts the frames this embed has had: a new number is a new frame (another artifact, part or editable). */
  gen: number;
  /** The frame's `title`: the artifact's title, else its kind. */
  frameTitle: string;
  kind: string;
  title: string;
  /** What the footer's Open button opens in a new tab. */
  open: string;
  scheme: 'light' | 'dark';
  rect: EmbedRect;
  /** `null`: none of it shows now (the frame stays, hidden, so it need not load again). */
  clip: EmbedRect | null;
  pointer: EmbedPointer;
}

/** A framed Shell's window, as far as this module uses it. */
export interface OverlayWindow {
  postMessage(message: unknown, targetOrigin: string): void;
}

/** Where the overlays are drawn (`embed-overlay-view.ts`; a test gives its own). */
export interface OverlayView {
  /** The page frame's box in the overlay layer, px; `null` when it is not laid out. */
  frameBox(): EmbedRect | null;
  /** Draws an embed, making its frame when `gen` is new (and dropping the one before). */
  draw(key: string, drawing: EmbedDrawing): void;
  /** Takes an embed and its frame away. */
  remove(key: string): void;
  /** The window of an embed's frame, once it has one. */
  frameWindow(key: string): unknown;
  /** The view is no longer used. */
  destroy?(): void;
}

export interface OverlayClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

export interface OverlayEnv {
  /** The Shell's origin: the framed Shells load from it, and only it is heard from them or posted to. */
  origin: string;
  /** The Shell's own artifact: a page cannot show it in itself. */
  ownId(): string | null;
  /** This Shell is itself shown as an embed: it draws none (a page shown inside another cannot show an artifact). */
  nested(): boolean;
  /** To the inner shell in the page frame. */
  toPage(message: EmbedEvent): void;
  /**
   * Whether the page shows and no dialog of the Shell's is over it (default: always). Until then no embed takes the
   * pointer, and each settles anew once it is: one that waited out of sight would otherwise take the first press the
   * moment it appears. Call {@link EmbedOverlays.relayout} when it changes.
   */
  active?(): boolean;
  clock?: OverlayClock;
}

/** The overlays made by {@link createEmbedOverlays}. */
export interface EmbedOverlays {
  /** An `embed_frame`, `embed_place` or `embed_drop` from the page frame (on a site). False when it was none. */
  fromPage(message: unknown): boolean;
  /**
   * A message that came to the Shell's window: true when it is from one of the overlays' frames (then it is theirs,
   * taken only from the Shell's own origin), false when it is from another window.
   */
  fromOverlay(source: unknown, origin: string, data: unknown): boolean;
  /** A scroll went to an embed's scroll proxy: the page scrolls by it. */
  scrolled(key: string, dx: number, dy: number): void;
  /** The layer or the page frame changed size, or the page became active or not: every embed is laid out again. */
  relayout(): void;
  /** Every embed goes (the page frame shows another document). */
  dropAll(): void;
  /** Where to draw from now (`null`: nowhere; every embed goes). */
  setView(view: OverlayView | null): void;
  /** The keys held now. */
  keys(): string[];
}

interface Embed {
  key: string;
  frame: FrameMessage;
  /** The last `embed_place`, in the inner shell's viewport. */
  place: EmbedAt | null;
  settle: EmbedSettle;
  timer: unknown;
  /** The framed Shell's address, once its frame is made (on the first place that shows any of it). */
  src: string | null;
  gen: number;
  /** The frame's Shell said hello as this embed's artifact: it is told the theme and input, and heard. */
  heard: boolean;
}

const systemClock: OverlayClock = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const jsonText = (value: unknown): string => JSON.stringify(value) ?? 'null';

export function createEmbedOverlays(env: OverlayEnv): EmbedOverlays {
  const clock = env.clock ?? systemClock;
  const embeds = new Map<string, Embed>();
  let view: OverlayView | null = null;

  const tell = (message: EmbedEvent): void => env.toPage(message);
  const refuse = (key: string, reason: string): void => tell({ openArtifacts: 'embed_event', key, event: 'refused', reason });

  const post = (e: Embed, message: Extract<HostToShell, { openArtifacts: 'host_hello' | 'embed_input' }>): void => {
    const win = view?.frameWindow(e.key) as OverlayWindow | null | undefined;
    win?.postMessage(message, env.origin);
  };
  const sayHello = (e: Embed): void => post(e, { openArtifacts: 'host_hello', protocol: HOST_PROTOCOL, caps: {}, theme: { scheme: e.frame.scheme } });
  const giveInput = (e: Embed): void => post(e, { openArtifacts: 'embed_input', input: e.frame.input });

  function drop(key: string): void {
    const e = embeds.get(key);
    if (!e) return;
    clock.clearTimeout(e.timer);
    embeds.delete(key);
    view?.remove(key);
  }

  function dropAll(): void {
    for (const key of [...embeds.keys()]) drop(key);
  }

  /** Lays the embed out from its last place, making its frame the first time any of it shows, and draws it. */
  function layout(e: Embed): void {
    clock.clearTimeout(e.timer);
    e.timer = undefined;
    if (!view || !e.place) return;
    const now = clock.now();
    const placed = embedLayout(e.place.rect, e.place.clip, view.frameBox());
    const at: EmbedAt = { ...placed, inert: e.place.inert };
    const active = env.active?.() ?? true;
    if (!e.src) {
      // It loads only once it shows.
      if (!at.clip) return;
      e.src = embedFrameAddress(env.origin, e.frame.id, e.frame, e.frame.editable, env.ownId());
      e.gen++;
      e.heard = false;
    }
    // Out of sight (for the pointer) while inactive: it settles from when it is active again.
    e.settle = settleAt(e.settle, active ? at : { ...at, clip: null }, now);
    const pointer = active ? embedPointer(at, e.settle, now) : at.inert ? 'none' : 'shield';
    // Still settling: look again when the wait is over.
    if (active && pointer === 'shield' && largeEnough(at.clip) && e.settle.until > now) {
      e.timer = clock.setTimeout(() => layout(e), e.settle.until - now);
    }
    const kind = embedKind(e.frame.type);
    view.draw(e.key, {
      src: e.src,
      gen: e.gen,
      frameTitle: e.frame.title || kind,
      kind,
      title: e.frame.title,
      open: embedOpenAddress(env.origin, e.frame.id, e.frame),
      scheme: e.frame.scheme,
      rect: at.rect,
      clip: at.clip,
      pointer,
    });
  }

  function onFrame(message: FrameMessage): void {
    const { key } = message;
    if (env.nested()) {
      drop(key);
      refuse(key, 'nested');
      return;
    }
    if (message.id === env.ownId()) {
      drop(key);
      refuse(key, 'self');
      return;
    }
    const e = embeds.get(key);
    if (!e) {
      if (embeds.size >= MAX_EMBEDS) {
        refuse(key, 'too_many');
        return;
      }
      embeds.set(key, { key, frame: message, place: null, settle: UNSETTLED, timer: undefined, src: null, gen: 0, heard: false });
      return;
    }
    const before = e.frame;
    e.frame = message;
    if (before.id !== message.id || before.part !== message.part || before.path !== message.path || before.editable !== message.editable) {
      // Another artifact, part or right: the frame goes, and another one shows (and settles) anew once any of it shows.
      if (e.src) {
        view?.remove(e.key);
        e.src = null;
        e.settle = UNSETTLED;
      }
      e.heard = false;
    } else if (e.heard) {
      if (before.scheme !== message.scheme) sayHello(e);
      if (jsonText(before.input) !== jsonText(message.input)) giveInput(e);
    }
    layout(e);
  }

  return {
    fromPage(received) {
      const message = embedOverlayOf(received);
      if (!message) {
        // An embed the Shell cannot draw as named: the page hears so, and what it showed under that key goes.
        const value = adoptLegacyEnvelope(received);
        if (isRecord(value) && value.openArtifacts === 'embed_frame' && typeof value.key === 'string' && EMBED_KEY.test(value.key)) {
          drop(value.key);
          refuse(value.key, 'bad_call');
        }
        return false;
      }
      switch (message.openArtifacts) {
        case 'embed_frame':
          onFrame(message);
          break;
        case 'embed_place': {
          const e = embeds.get(message.key);
          if (!e) break;
          e.place = { rect: message.rect, clip: message.clip, inert: message.inert };
          layout(e);
          break;
        }
        case 'embed_drop':
          if (message.key === null) dropAll();
          else drop(message.key);
          break;
      }
      return true;
    },

    fromOverlay(source, origin, data) {
      if (!view || source === null || source === undefined) return false;
      let e: Embed | undefined;
      for (const candidate of embeds.values()) {
        if (candidate.src && view.frameWindow(candidate.key) === source) {
          e = candidate;
          break;
        }
      }
      if (!e) return false;
      // Its frame's window, showing a document of another origin (or an opaque one): nothing it says counts.
      if (origin !== env.origin) return true;
      const value = adoptLegacyEnvelope(data);
      if (!isRecord(value)) return true;
      if (value.openArtifacts === 'shell_hello') {
        const hello = shellToHostOf(value);
        // The frame shows the artifact it was made for (not another one it went on to): it gets the theme and the
        // input, and the page hears it is there.
        e.heard = hello?.openArtifacts === 'shell_hello' && hello.id === e.frame.id;
        if (!e.heard) return true;
        sayHello(e);
        giveInput(e);
        tell({ openArtifacts: 'embed_event', key: e.key, event: 'hello' });
        return true;
      }
      if (!e.heard) return true;
      const said = pageEmbedOf(value);
      if (said?.openArtifacts === 'embed_size') tell({ openArtifacts: 'embed_event', key: e.key, event: 'size', height: said.height, ...(said.fills ? { fills: true } : {}) });
      else if (said?.openArtifacts === 'embed_emit') tell({ openArtifacts: 'embed_event', key: e.key, event: 'emit', data: said.data });
      else if (said?.openArtifacts === 'embed_part') tell({ openArtifacts: 'embed_event', key: e.key, event: 'part', found: said.found });
      return true;
    },

    scrolled(key, dx, dy) {
      const e = embeds.get(key);
      if (!e || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
      tell({ openArtifacts: 'embed_event', key, event: 'scroll', dx, dy });
    },

    relayout() {
      for (const e of embeds.values()) layout(e);
    },

    dropAll,

    setView(next) {
      if (view === next) return;
      dropAll();
      view?.destroy?.();
      view = next;
    },

    keys: () => [...embeds.keys()],
  };
}
