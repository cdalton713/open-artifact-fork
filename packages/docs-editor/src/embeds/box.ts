/** An artifact shown in the page: its frame, what stands there when its part is gone, and the handles that size it. */
import { watchCardEscape, watchCardPart } from '@openartifactsai/editor-kit/part-report';
import { uiText } from '@openartifactsai/ui/language';
import type { ShownArtifact } from './artifacts.ts';
import { type Handles, type Sized, sizeHandles } from './handles.ts';
import type { Size } from './size.ts';

export interface LiveBox {
  readonly element: HTMLElement;
  /** The address of the page that shows its artifact, to edit there or to read; empty while the artifact is not known. */
  readonly page: string;
  /** Null while its artifact is not loaded. */
  readonly frame: HTMLIFrameElement | null;
  /** The height its page asked for. */
  natural: number | null;
  /** A size being tried, before it is written. */
  tried: Partial<Size> | null;
  /** `null`: the host has not said what the artifact is. */
  show(artifact: ShownArtifact | null, sizable: boolean): void;
  load(): void;
  /** Its page has said how tall it is, which it does once it has loaded. */
  started(): void;
  unload(): void;
  /** Says its new size, once drawn. */
  tell(): void;
  destroy(): void;
}

/** A page that has said nothing by then shows as it is, ms. */
const START_MS = 5000;
/** What a page did to scroll as it started may come here this long after its word that it has, ms. */
const LATE_MS = 100;

/** An artifact of the type `page`: once it has loaded, and as it grows, its Shell tells its height to who asks. */
export const tellsHeight = (src: string): boolean => new URL(src).searchParams.has('open_artifacts_embed');

export function liveBox({ sized, left }: { sized: Sized; left(frame: HTMLIFrameElement): void }): LiveBox {
  const element = document.createElement('div');
  element.className = 'live-embed';
  let artifact: ShownArtifact | null = null;
  let frame: HTMLIFrameElement | null = null;
  let unwatch: (() => void)[] = [];
  let missing: HTMLElement | null = null;
  let handles: Handles | null = null;

  const partFound = (found: boolean): void => {
    if (!frame || !artifact) return;
    frame.style.visibility = found ? '' : 'hidden';
    frame.tabIndex = found ? 0 : -1;
    missing?.remove();
    missing = null;
    if (found) return;
    missing = document.createElement('div');
    missing.className = 'live-embed-missing';
    missing.dataset.partMissing = '';
    const says = document.createElement('span');
    says.setAttribute('role', 'status');
    says.textContent = uiText('This part can\u2019t be found.');
    const open = document.createElement('a');
    open.href = artifact.href;
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    open.textContent = uiText('Open');
    missing.append(says, open);
    frame.after(missing);
  };

  let starting = 0;
  const showIn = (ms: number): void => {
    clearTimeout(starting);
    starting = window.setTimeout(() => { if (frame) delete frame.dataset.starting; }, ms);
  };

  const unload = (): void => {
    clearTimeout(starting);
    unwatch.forEach(stop => stop());
    unwatch = [];
    if (frame && document.activeElement === frame) {
      frame.blur();
      window.focus();
    }
    frame?.remove();
    missing?.remove();
    frame = missing = null;
  };

  const load = (): void => {
    if (frame || !artifact) return;
    const { frame: src, title, editable } = artifact;
    frame = document.createElement('iframe');
    frame.dataset.openArtifactsCard = editable ? 'edit' : 'read';
    frame.title = title;
    frame.allow = 'fullscreen';
    frame.referrerPolicy = 'no-referrer';
    frame.tabIndex = 0;
    frame.src = src;
    // A page that is no editor of ours may focus a field or scroll as it starts, which takes everything it stands in
    // along: until then it stands outside what scrolls.
    if (tellsHeight(src)) {
      frame.dataset.starting = 'loading';
      showIn(START_MS);
    }
    const opened = frame;
    unwatch = [
      watchCardPart(opened, src, partFound),
      watchCardEscape(opened, src, () => { if (!handles?.cancel()) left(opened); }),
    ];
    element.prepend(frame);
  };

  return {
    element,
    natural: null,
    tried: null,
    get page() { return artifact?.frame ?? ''; },
    get frame() { return frame; },
    show(next, sizable) {
      if (next?.frame !== artifact?.frame) unload();
      artifact = next;
      if (frame && next) frame.title = next.title;
      if (sizable && !handles) {
        handles = sizeHandles(sized);
        element.append(...handles.elements);
      } else if (!sizable && handles) {
        handles.cancel();
        handles.elements.forEach(handle => handle.remove());
        handles = null;
      }
    },
    load,
    started() {
      if (frame?.dataset.starting !== 'loading') return;
      frame.dataset.starting = 'loaded';
      showIn(LATE_MS);
    },
    unload,
    tell: () => handles?.tell(),
    destroy() {
      handles?.cancel();
      unload();
      element.remove();
    },
  };
}
