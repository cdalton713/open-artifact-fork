/**
 * Where on a board a few words point: the sections and headings they name.
 * Words that each name a section of their own give all of those sections;
 * words that belong together ("launch plan") give the one place that has them.
 */

import { elementBounds, elementBoundsWithTitle, type Box, type ElementMeasures } from './geometry.ts';
import { elementSitsInBox } from './layout.ts';
import { orderElementsForReading } from './reading-order.ts';
import { TEXT_SIZE_STYLES, elementPlainText, textStyleForSize, type BoardElement, type ElementId } from './schema.ts';

/** A place that words can name. */
export interface NamedPlace {
  id: ElementId;
  /** The section's title, or the heading itself. */
  heading: string;
  /** What stands in the section (nothing for a heading on its own). */
  text: string;
  /** A section with a title; `false`: a heading that stands on the board. */
  section: boolean;
  box: Box;
}

/** A word is known by its first letters, so "plans" and "planning" find "plan". */
const WORD_START = 4;
const ONE_SIGN_WORDS = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}';
const WORD = new RegExp(`[${ONE_SIGN_WORDS}]|(?:(?![${ONE_SIGN_WORDS}])[\\p{L}\\p{M}\\p{N}])+`, 'gu');
const ARTICLES = new Set(['a', 'an']);
const JOINING_WORDS = new Set(['the', 'of', 'for']);

/** Text as it is compared: one case, straight apostrophes, no commas inside numbers. */
function comparable(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replaceAll('\u2018', "'")
    .replaceAll('\u2019', "'")
    .replace(/(?<=\d),(?=\d)/g, '')
    .trim();
}

function wordStarts(text: string, skipSmall = false): Set<string> {
  const words = comparable(text).match(WORD) ?? [];
  const kept = skipSmall ? words.filter((word, i) => !JOINING_WORDS.has(word) && !(i === 0 && words.length > 1 && ARTICLES.has(word))) : words;
  return new Set(kept.map((word) => (word.endsWith('s') ? word.slice(0, -1) : word).slice(0, WORD_START)));
}

/** Free text set large enough to head what is around it. */
const isHeading = (element: BoardElement): boolean => element.type === 'text' && textStyleForSize(element.size).px >= TEXT_SIZE_STYLES.large.px;

/** The titled sections and the headings of `elements`, in reading order. */
export function namedPlaces(elements: readonly BoardElement[], measures?: ElementMeasures): NamedPlace[] {
  const boxes = new Map(elements.map((element) => [element.id, elementBounds(element, measures)] as const));
  return orderElementsForReading(elements, measures).flatMap((element): NamedPlace[] => {
    if (element.type === 'container' && element.text.trim() !== '') {
      const text = elements.flatMap((other) => {
        const box = boxes.get(other.id);
        return other.id !== element.id && box && elementSitsInBox(element, other, box) ? elementPlainText(other) || [] : [];
      });
      return [{ id: element.id, heading: element.text, text: text.join(' '), section: true, box: elementBoundsWithTitle(element, measures, true) ?? element }];
    }
    const box = boxes.get(element.id);
    const words = elementPlainText(element);
    return box && isHeading(element) && words.trim() !== '' ? [{ id: element.id, heading: words, text: '', section: false, box }] : [];
  });
}

const isCalled = (place: NamedPlace, name: string): boolean => place.id === comparable(name) || comparable(place.heading) === comparable(name);

const startsWith = (place: NamedPlace, name: string): boolean => place.id === comparable(name) || `${comparable(place.heading)} `.startsWith(`${comparable(name)} `);

function headingHas(place: NamedPlace, names: readonly string[]): boolean {
  const wanted = names.flatMap((name) => [...wordStarts(name, true)]);
  const has = wordStarts(place.heading);
  return wanted.length > 0 && wanted.every((word) => has.has(word));
}

/** The section that is this name's own: called so, else starting with it, else with its words in the title. */
function ownSection(places: readonly NamedPlace[], name: string): NamedPlace | undefined {
  return (
    places.find((place) => isCalled(place, name)) ??
    places.find((place) => place.section && startsWith(place, name)) ??
    places.find((place) => place.section && headingHas(place, [name]))
  );
}

/** The place with most of the words (over half of them) in its heading or its contents; words in the heading count twice. */
function mostWordsOf(places: readonly NamedPlace[], name: string): NamedPlace | undefined {
  const wanted = [...wordStarts(name)];
  let best: { place: NamedPlace; score: number } | undefined;
  for (const place of places) {
    const heading = wordStarts(place.heading);
    const all = wordStarts(`${place.heading} ${place.text}`);
    const share = (words: ReadonlySet<string>): number => wanted.filter((word) => words.has(word)).length / wanted.length;
    if (!(share(all) > 0.5)) continue;
    // Between places that only have the words inside, the smaller one says more.
    const score = share(all) + (share(heading) || 1 / Math.max(1, place.box.h));
    if (!best || score > best.score) best = { place, score };
  }
  return best?.place;
}

/** The places `names` (words, titles or ids) point at, in the order given; none when nothing on the board fits. */
export function placesNamed(places: readonly NamedPlace[], names: readonly string[]): NamedPlace[] {
  const given = names.map((name) => name.trim()).filter((name) => name !== '');
  const separate = given.length > 0 && given.every((name) => places.some((place) => startsWith(place, name)));
  const singleWords = given.length > 2 && given.every((name) => !/\s/.test(name));
  const together = given.length > 1 && !separate ? places.find((place) => headingHas(place, given)) : undefined;
  if (together) return [together];
  if (singleWords && !separate) {
    const own = new Set(given.flatMap((name) => ownSection(places, name) ?? []));
    if (own.size === given.length) return [...own];
    const whole = mostWordsOf(places, given.join(' '));
    if (whole) return [whole];
  }
  const each = given.flatMap(
    (name) =>
      places.find((place) => place.id === comparable(name)) ??
      places.find((place) => startsWith(place, name)) ??
      places.find((place) => headingHas(place, [name])) ??
      mostWordsOf(places, name) ??
      [],
  );
  return [...new Set(each)];
}
