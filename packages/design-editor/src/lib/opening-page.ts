/**
 * The page a canvas opens on when its address names no place: the one its address
 * names as `#page=<id>`, else the one last open in this browser, else the one
 * `launch` names, else the first. A canvas set to open on one artboard opens
 * there, whatever was viewed before.
 */
import type { Canvas } from '@openartifactsai/design-core';

/** Only a playing screen can turn a still artboard link into a running prototype. */
export function resumesPrototype(previous: string | null, file: string): boolean {
  if (!previous) return false;
  try {
    const state: unknown = JSON.parse(previous);
    return !!state && typeof state === 'object' && 'v' in state && state.v === 1 &&
      'plays' in state && state.plays === true && 'file' in state && state.file === file;
  } catch {
    return false;
  }
}

export function openingPage(canvas: Pick<Canvas, 'pages' | 'launch'>, linked: string | null, kept: string | null): string | null {
  const has = (page: string) => canvas.pages.some((each) => each.id === page);
  const { launch } = canvas;
  if (linked) return linked;
  if (kept && launch?.view !== 'focused' && has(kept)) return kept;
  if (launch?.view === 'canvas' && launch.page && has(launch.page)) return launch.page;
  return canvas.pages[0]?.id ?? null;
}
