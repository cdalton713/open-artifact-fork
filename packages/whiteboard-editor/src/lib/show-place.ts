/**
 * Where on the board a place the agent asks to show is: the page it is on
 * and the elements (or the area) to frame there.
 */

import {
  arrowBoundsBox,
  boardPages,
  elementBoundsWithTitle,
  elementPlainText,
  namedPlaces,
  orderElementsForReading,
  pageContent,
  pageOf,
  placesNamed,
  unionBounds,
  type BoardContent,
  type BoardElement,
  type Box,
  type ElementId,
  type ElementMeasures,
  type PageId,
} from '@openartifactsai/whiteboard-core';
import type { AgentView } from '@openartifactsai/runtime';

/** Kept clear around a shown place, screen px. */
export const SHOW_PADDING = 48;
/** The closest a shown place is zoomed to. */
export const SHOW_MAX_ZOOM = 2;
/** How long a place that is not on the board yet is looked for, ms. */
export const SHOW_SEARCH_MS = 4000;
/** How often it is looked for, ms. */
export const SHOW_RETRY_MS = 500;

/** What to bring into view: a page, and an area of it (the whole page when left out). */
export interface PlaceToShow {
  page: PageId;
  area?: Box;
}

const oneSpaced = (text: string): string => text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();

/** The elements of `elements` that the words name, else those that say them. */
function elementsNamed(elements: readonly BoardElement[], names: readonly string[], measures?: ElementMeasures): ElementId[] {
  const places = placesNamed(namedPlaces(elements, measures), names);
  if (places.length > 0) return places.map((place) => place.id);
  const said = orderElementsForReading(elements, measures).map((element) => ({ id: element.id, words: oneSpaced(elementPlainText(element)) }));
  return names.flatMap((name) => {
    const wanted = oneSpaced(name);
    return (wanted !== '' && said.find(({ words }) => words.includes(wanted))?.id) || [];
  });
}

/** The box around `ids`, section titles and whole arrows included. */
function boxAround(elements: readonly BoardElement[], ids: readonly ElementId[], measures?: ElementMeasures): Box | undefined {
  const byId = new Map(elements.map((element) => [element.id, element]));
  const boxOf = (id: ElementId): Box | undefined => {
    const element = byId.get(id);
    if (element?.type === 'arrow') return arrowBoundsBox(element, byId, measures);
    return element && elementBoundsWithTitle(element, measures, true);
  };
  return unionBounds(ids.flatMap((id) => boxOf(id) ?? []));
}

/**
 * Where `view` points on the board, with `open` the page being looked at.
 * Words are looked for on the page the request names, else on the open page
 * and then on the others. Null when nothing on the board fits yet.
 */
export function placeToShow(view: AgentView, whole: BoardContent, open: PageId, measures?: ElementMeasures): PlaceToShow | null {
  const pages = boardPages(whole);
  const named = view.page === undefined ? undefined : (pages.find((page) => page.id === view.page) ?? pages.find((page) => page.name === view.page));
  if (view.page !== undefined && named === undefined) return null;
  const framed = (page: PageId, elements: readonly BoardElement[], ids: readonly ElementId[]): PlaceToShow | null => {
    const area = boxAround(elements, ids, measures);
    return area ? { page, area } : null;
  };

  if (view.at?.length) {
    const present = new Set(whole.elements.map((element) => element.id));
    const ids = view.at.filter((id) => present.has(id));
    const first = ids[0];
    if (first === undefined) return null;
    const page = pageOf(whole, first);
    return framed(page, pageContent(whole, page).elements, ids.filter((id) => pageOf(whole, id) === page));
  }
  if (view.text?.length) {
    const order = named ? [named.id] : [open, ...pages.map((page) => page.id).filter((id) => id !== open)];
    for (const page of order) {
      const { elements } = pageContent(whole, page);
      const place = framed(page, elements, elementsNamed(elements, view.text, measures));
      if (place) return place;
    }
    return null;
  }
  const page = named?.id ?? open;
  if (view.area) return { page, area: view.area };
  return named ? { page } : null;
}
