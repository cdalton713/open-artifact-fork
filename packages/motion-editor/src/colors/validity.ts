import {
  COLORS_SETTINGS, SCENES_MODULE, baseCssColors, filmSources, joinSplitModules, parseJsonRecord, type Film,
} from '@openartifactsai/motion-core';

/** Recheck a pending picker value against the documents being saved, including newly split sources. */
export function isPaintable(film: Pick<Film, 'script' | 'modules'>, was: string, limit: number = COLORS_SETTINGS.most): boolean {
  const modules = joinSplitModules(film.modules);
  if (modules.some((entry) => entry.name === 'look.json')) return false;
  const scenes = modules.find((entry) => entry.name === SCENES_MODULE);
  if (parseJsonRecord(scenes?.text)?.stage === 'rough') return false;
  const sources = filmSources({ script: film.script, modules });
  return baseCssColors(sources, limit).some((color) => color.was === was);
}
