/**
 * The page's colour mode: the UI follows the system unless the host pins
 * `data-theme` on `<html>`; `data-mode` mirrors that for the dashboard's own
 * styles, and `data-mode-pin` (a mode fixed in the page itself) comes first.
 */

export type ColorMode = 'light' | 'dark';

const MODE_SOURCE_ATTRIBUTES = ['data-mode-pin', 'data-theme'];

const isColorMode = (value: string | null): value is ColorMode => value === 'light' || value === 'dark';

/** The mode the root asks for, or null to leave it to the system. */
export function readColorMode(root: Pick<Element, 'getAttribute'>): ColorMode | null {
  return MODE_SOURCE_ATTRIBUTES.map((name) => root.getAttribute(name)).find(isColorMode) ?? null;
}

/** Keeps `data-mode` on the document's root in step; returns a stop function. */
export function followColorScheme(doc: Document = document): () => void {
  const root = doc.documentElement;
  const sync = (): void => {
    const mode = readColorMode(root);
    if (mode === null) root.removeAttribute('data-mode');
    else root.setAttribute('data-mode', mode);
  };
  sync();
  const Observer = doc.defaultView?.MutationObserver;
  if (Observer === undefined) return () => undefined;
  const observer = new Observer(sync);
  observer.observe(root, { attributes: true, attributeFilter: MODE_SOURCE_ATTRIBUTES });
  return () => observer.disconnect();
}

/**
 * Sets the language (and direction) of the dashboard's content (`dash/meta.lang`)
 * on the element that holds it. The surrounding controls keep the editor language.
 */
export function applyPageLanguage(lang: string | null, element: HTMLElement): void {
  if (lang === null) {
    element.removeAttribute('lang');
    element.removeAttribute('dir');
    return;
  }
  element.lang = lang;
  const direction = textDirection(lang);
  if (direction !== undefined) element.dir = direction;
}

const RTL_LANGUAGES = new Set(['ar', 'arc', 'dv', 'fa', 'ha', 'he', 'khw', 'ks', 'ku', 'ps', 'sd', 'ur', 'yi']);

/** `rtl` for a right-to-left language tag, `ltr` otherwise. */
export function textDirection(lang: string): 'ltr' | 'rtl' | undefined {
  try {
    const locale = new Intl.Locale(lang) as Intl.Locale & { getTextInfo?: () => { direction?: string }; textInfo?: { direction?: string } };
    const info = locale.getTextInfo?.() ?? locale.textInfo;
    if (info?.direction === 'rtl' || info?.direction === 'ltr') return info.direction;
    return RTL_LANGUAGES.has(locale.language) ? 'rtl' : 'ltr';
  } catch {
    return undefined;
  }
}
