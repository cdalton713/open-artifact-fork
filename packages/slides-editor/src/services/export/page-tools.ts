import { slideTitle, type Slide } from '@openartifactsai/slides-core';
import { uiFormat, uiText } from '../../i18n/locale.ts';

/** This function travels inside a saved web page. All dependencies are arguments. */
export function createPageTools(
  frames: HTMLElement[],
  notes: string[] | undefined,
  position: () => number,
  handleKey: (event: KeyboardEvent) => void,
  fullscreen: () => void,
  say: (notice: string) => void,
  words: PageLabels,
) {
  const preference = 'open-artifacts.page.single-keys';
  let shortcuts = true;
  try { shortcuts = localStorage.getItem(preference) !== '0'; } catch { /* Storage can be unavailable on disk. */ }
  const tools = document.createElement('details');
  tools.className = 'open-artifacts-more';
  const summary = document.createElement('summary');
  summary.setAttribute('aria-label', words.more);
  summary.textContent = '\u2022\u2022\u2022';
  const choices = document.createElement('div');
  tools.append(summary, choices);
  document.body.append(tools);

  function closeMenu() {
    tools.open = false;
    summary.focus({ preventScroll: true });
  }
  function option(title: string, action: () => void) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = title;
    button.addEventListener('click', action);
    choices.append(button);
    return button;
  }
  let popup: Window | null = null;
  function closeNotes() {
    if (popup && !popup.closed) popup.close();
    popup = null;
  }
  function refresh() {
    if (!popup || popup.closed) return;
    const content = popup.document.querySelector('main');
    const heading = popup.document.querySelector('h1');
    if (!content || !heading) return;
    const i = position();
    heading.textContent = frames[i]?.getAttribute('aria-label') ?? '';
    content.textContent = notes?.[i] || words.empty;
    popup.scrollTo(0, 0);
  }
  function toggleNotes() {
    if (popup && !popup.closed) return closeNotes();
    const opened = window.open('', '_blank', 'popup,width=540,height=640');
    if (!opened) return say(words.blocked);
    popup = opened;
    opened.addEventListener('pagehide', () => { if (popup === opened) popup = null; }, { once: true });
    const doc = popup.document;
    doc.title = words.notes + ' \u00b7 ' + document.title;
    doc.body.style.cssText = 'margin:32px;background:#202124;color:#f1f3f4;font:24px/1.55 system-ui,sans-serif;overflow-wrap:anywhere';
    const header = doc.createElement('h1');
    header.style.cssText = 'margin:0 0 1em;color:#bfc5cd;font-size:16px';
    const content = doc.createElement('main');
    content.style.whiteSpace = 'pre-wrap';
    content.dir = 'auto';
    content.setAttribute('aria-live', 'polite');
    doc.body.replaceChildren(header, content);
    popup.addEventListener('keydown', event => {
      if (event.key === 'Escape') return closeNotes();
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const page = doc.scrollingElement;
        if (page && page.scrollHeight > page.clientHeight) return;
      }
      handleKey(event);
    });
    refresh();
  }
  if (notes) option(words.notes, () => { closeMenu(); toggleNotes(); });
  if (document.fullscreenEnabled) option(words.fullscreen, () => { closeMenu(); fullscreen(); });
  const toggle = option(words.keys, () => {
    shortcuts = !shortcuts;
    toggle.setAttribute('aria-checked', String(shortcuts));
    try { localStorage.setItem(preference, shortcuts ? '1' : '0'); } catch { /* session only */ }
  });
  toggle.setAttribute('role', 'switch');
  toggle.setAttribute('aria-checked', String(shortcuts));
  window.addEventListener('pagehide', closeNotes);
  document.addEventListener('focusin', event => {
    if (!tools.contains(event.target as Node)) tools.open = false;
  });
  frames.forEach(frame => { frame.tabIndex = -1; });
  return {
    refresh, toggleNotes,
    enabled: () => shortcuts,
    dismiss() {
      if (!tools.open) return false;
      closeMenu();
      return true;
    },
  };
}

/** What a page of the file is called: "Slide 2 of 5: Results". */
export function pageName(slide: Slide, number: number, count: number): string {
  const title = slideTitle(slide, 80);
  return title ? uiFormat`Slide ${number} of ${count}: ${title}` : uiFormat`Slide ${number} of ${count}`;
}

export const PAGE_LABELS = {
  more: uiText('More'), notes: uiText('Speaker notes'), empty: uiText('No notes on this slide.'),
  keys: uiText('Single-key shortcuts'), fullscreen: uiText('Toggle full screen'),
  blocked: uiText('Pop-ups are blocked. Allow them, then try again to see the speaker notes.'),
  previous: uiText('Previous'), next: uiText('Next'), emptyCell: uiText('empty'),
  play: uiText('Play video'), video: uiText('Video'),
};
export type PageLabels = typeof PAGE_LABELS;
