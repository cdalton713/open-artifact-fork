/** What is different for a page shown inside another artifact, in an embed or as a board's live card. */

import { framed, isRecord, named, nested, openedPath, pagePath, parentWin, SHELL } from './frame.ts';
import { SHOWN_PART_CSS, showPart } from './shown-part.ts';
import { staysInside } from './stays-inside.ts';

/** The narrowest a page is laid out, px; a smaller frame shows part of its width. */
export const MIN_LAYOUT_WIDTH = 200;
/** A page at most this much taller than its frame has no scroll bar, px. */
const NEARLY_FITS = 40;
/** On the root of a page about as tall as its frame. */
const NO_BAR = 'data-no-bar';

const SHOWN_INSIDE_CSS = `
[${NO_BAR}] { scrollbar-width: none !important; }
@media (width < ${MIN_LAYOUT_WIDTH}px) { html { min-width: ${MIN_LAYOUT_WIDTH}px !important; } }
/* A chart drawn at a fixed size gives way to a narrower frame. */
:where(canvas[style*="box-sizing: border-box"]) { max-width: 100%; }
`;

/** Call once, before the page's own scripts run. */
export function shownInside(): void {
  if (named.within !== true || !framed || nested) return;
  const root = document.documentElement;
  // For the page's own styles.
  root.setAttribute('data-embedded', '');

  const sheet = new CSSStyleSheet();
  sheet.replaceSync(SHOWN_INSIDE_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];

  const fits = (): void => {
    root.toggleAttribute(NO_BAR, root.scrollHeight - innerHeight < NEARLY_FITS && root.scrollWidth <= root.clientWidth + 1);
  };
  new ResizeObserver(fits).observe(root);
  addEventListener('resize', fits);

  const wasSent = staysInside();
  // Only the page the address opens has the part the address names.
  const show = pagePath === openedPath ? showPart(location.hash.slice(1), (shown) => sheet.replaceSync(SHOWN_INSIDE_CSS + (shown ? SHOWN_PART_CSS : ''))) : null;
  // Heard before the page's own code hears of either: what that code then does is not the person's doing.
  addEventListener(
    'message',
    (ev: MessageEvent<unknown>) => {
      if (ev.source !== parentWin || ev.origin !== SHELL || !isRecord(ev.data)) return;
      const goto = ev.data.__frame_anchor_goto;
      if (!goto && !('__frame_embed_input' in ev.data)) return;
      wasSent();
      if (isRecord(goto) && typeof goto.fragment === 'string') show?.(goto.fragment);
    },
    true,
  );
}
