import { filmPages, filmViewTitle, type FilmPage, type FilmVersions, type FilmView } from '@openartifactsai/motion-core';
import { uiText } from '../i18n/labels.ts';
import { versionLabel } from './store.ts';
import { ORIGINAL, versionNumber } from './words.ts';

export function nextPageName(pages: readonly FilmPage[]): string {
  const names = new Set(pages.map((page) => page.name));
  let number = pages.length + 1;
  while (names.has(`Page ${number}`)) number++;
  return `Page ${number}`;
}

export function namedPages(pages: FilmPage[]) {
  const shown = new Set<string>();
  return pages.map((page, index) => {
    const n = page.id === null ? 1 : index + 1;
    const base = page.name || uiText('Page {0}', n);
    let label = base;
    for (let i = 2; shown.has(label); i++) label = `${base} (${i})`;
    shown.add(label);
    return { ...page, name: label, storedName: page.name || `Page ${n}` };
  });
}

export function titleForView(title: string, versions: FilmVersions, view: FilmView): string {
  const { version } = view;
  if (version === null) return filmViewTitle(title, view);
  const name = versionLabel(versions, version, ORIGINAL, versionNumber);
  const page = namedPages(filmPages(versions)).find((each) => each.versions.includes(version));
  return filmViewTitle(title, view, page?.id ? `- ${page.name} ${name}` : name);
}
