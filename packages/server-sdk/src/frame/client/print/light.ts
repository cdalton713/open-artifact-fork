/** Dark pages on white paper: the page is asked for its light colours, and its ground is painted behind the print. */

import { bodyElements, isAppleBrowser } from './boxes.ts';
import { channelsOf, gradientColors, isLight } from './colors.ts';
import type { Changes } from './undo.ts';

/** Runs `apply` now, and again when the system changes between light and dark. */
export function onColorScheme(changes: Changes, apply: () => void): void {
  apply();
  changes.listen(matchMedia('(prefers-color-scheme: dark)'), 'change', apply);
}

/**
 * Asks the page for its light colours. A page with a canvas keeps the ones it has (`system`), as what is drawn would not
 * change with them. A theme that the page's own switch has chosen stays, unless it is all that makes the page dark.
 */
export function askForLight(changes: Changes): 'light' | 'system' {
  const root = document.documentElement;
  const { theme } = root.dataset;
  const { colorScheme } = root.style;
  const colors = document.querySelector('canvas') ? 'system' : 'light';
  changes.add(() => (root.style.colorScheme = colorScheme));
  const isDarkBySwitch = theme === 'dark' && colorScheme === 'dark';
  if (colors === 'light' && (!theme || isDarkBySwitch)) {
    root.dataset.theme = 'light';
    if (isDarkBySwitch) root.style.colorScheme = '';
    changes.add(() => {
      if (theme) root.dataset.theme = theme;
      else delete root.dataset.theme;
    });
  }
  const declared = getComputedStyle(root).colorScheme;
  const supported = declared && declared !== 'normal' ? declared : (document.querySelector<HTMLMetaElement>('meta[name=color-scheme]')?.content ?? '');
  if (supported.includes('light')) {
    const staysDark = colors === 'system' && supported.includes('dark') && matchMedia('(prefers-color-scheme: dark)').matches;
    root.style.colorScheme = staysDark ? 'dark' : 'light';
  }
  return colors;
}

/** The colour behind the page: of the root, the body, or the outermost part that fills the window. */
function groundColor(): string | null {
  const { clientWidth, clientHeight } = document.documentElement;
  const fills = (element: Element): boolean => {
    const { width, height } = element.getBoundingClientRect();
    return width >= clientWidth - 1 && height >= clientHeight - 1;
  };
  for (const element of [document.documentElement, ...bodyElements().slice(0, 200)]) {
    if (element !== document.documentElement && element !== document.body && !fills(element)) continue;
    const { backgroundColor, backgroundImage } = getComputedStyle(element);
    if (backgroundImage.includes('url(')) return null;
    const color = [...gradientColors(backgroundImage), backgroundColor].find((each) => channelsOf(each)[3] === 255);
    if (color) return color;
  }
  return null;
}

/**
 * A page that is dark in its light theme too goes back to its dark theme, whose colours fit that ground. `hadSwitch`: its
 * own switch had chosen the dark theme. Says whether it went back.
 */
export function backToDark(hadSwitch: boolean): boolean {
  const { dataset, style } = document.documentElement;
  if (dataset.theme === 'dark') return false;
  /** The ground and, where that is no one colour, what is written on it. */
  const look = (): [ground: string | null, text: string] => {
    const ground = groundColor();
    return [ground, ground === null ? getComputedStyle(document.body).color : ''];
  };
  const [ground, text] = look();
  const isDark = ground === null ? isLight(text) : !isLight(ground);
  if (!isDark) return false;
  dataset.theme = 'dark';
  if (look().join() !== [ground, text].join()) {
    dataset.theme = 'light';
    return false;
  }
  if (hadSwitch) style.colorScheme = 'dark';
  return true;
}

/** Paints the page's ground behind all of the print, also where the page itself ends earlier. */
export function paintGround(height: number, changes: Changes): void {
  const ground = document.createElement('div');
  Object.assign(ground.style, { position: 'absolute', inset: '0 0 auto', height: `${height}px`, zIndex: '-2147483647' });
  onColorScheme(changes, () => {
    let paint = 'Canvas';
    // The browser takes the root's own ground for the whole page, and the body's when the root has none.
    for (const element of [document.body, document.documentElement]) {
      const { background, backgroundColor, backgroundImage } = getComputedStyle(element);
      if (backgroundImage !== 'none' || channelsOf(backgroundColor)[3] > 0) paint = background;
    }
    ground.style.background = paint;
  });
  document.documentElement.append(ground);
  changes.add(() => ground.remove());
}

/** Safari prints a gradient that fades to nothing wrongly under dark text when it has to keep the page's exact colours. */
export function hasFadesSafariSpoils(): boolean {
  if (!isAppleBrowser() || isLight(getComputedStyle(document.body).color)) return false;
  return [...document.querySelectorAll('*')].some((element) =>
    [undefined, '::before', '::after'].some((pseudo) => {
      const { backgroundImage } = getComputedStyle(element, pseudo);
      return backgroundImage.includes('gradient(') && gradientColors(backgroundImage).some((color) => channelsOf(color)[3] < 255);
    }),
  );
}
