/** Finds words of a source in the text drawn from it, where the drawing keeps no places. */
import type { Span } from './diagram-source.ts';

const closest = (places: readonly number[], to: number): number => places.reduce((best, place) => (Math.abs(place - to) < Math.abs(best - to) ? place : best));

function* placesOf(words: string, text: string): Generator<number> {
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) yield at;
}

const ADDRESS = String.raw`(?:(?:[^()\s\]]|\](?!\()|\([^()\s]*\))+|[^)\s[]+)`;
/** The marks of Markdown: around words, in links, at the start of quotes, headings and items. */
const MARKS = new RegExp(String.raw`[*_~\x60#>|]|\[|\]\(${ADDRESS}\)|^\s*(?:[-*]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)`, 'gm');
const BAR = '\ue001';

/** The words of a stretch of Markdown as they are drawn; `between` stands where a line ends. */
export const drawnWords = (markdown: string, between = ''): string => markdown.replaceAll(String.raw`\|`, BAR).replace(MARKS, '').replace(/\n+/g, between).replaceAll(BAR, '|').trim();

/** Where `text` has `words`, `*` in it aside: of several places, the one nearest to `share` of the way through. */
export function nearestWords(text: string, words: string, share: number): Span | null {
  const stars: number[] = [];
  const plain = text.replace(/\*/g, (_, at: number) => {
    stars.push(at);
    return '';
  });
  const places = words ? [...placesOf(words, plain)] : [];
  if (!places.length) return null;
  const from = closest(places, share * plain.length);
  const inText = (place: number) => stars.reduce((at, star) => (star <= at ? at + 1 : at), place);
  return { from: inText(from), to: inText(from + words.length - 1) + 1 };
}

const LETTER = /[A-Za-z0-9]/;

/** Where whole words stand in order in a text of several pieces, for a stretch that runs over cells or items. */
export function wordsInOrder(pieces: readonly string[], words: string, share: number): Span[] {
  const wanted = words.split(/\s+/).filter(word => word.length > 1);
  const text = pieces.join('\0');
  const whole = (word: string, from: number): number[] =>
    [...placesOf(word, text)].filter(
      at =>
        at >= from &&
        !(LETTER.test(word[0]!) && LETTER.test(text[at - 1] ?? '')) &&
        !(LETTER.test(word.at(-1)!) && LETTER.test(text[at + word.length] ?? '')),
    );
  while (wanted.length > 1 && !whole(wanted[0]!, 0).length) wanted.shift();
  if (wanted.length < 2) return [];
  const [first, ...rest] = wanted as [string, ...string[]];
  const from = closest(whole(first, 0), share * text.length);
  const found: Span[] = [{ from, to: from + first.length }];
  for (const word of rest) {
    const [at] = whole(word, found.at(-1)!.to);
    if (at !== undefined) found.push({ from: at, to: at + word.length });
  }
  if (found.length < Math.ceil(wanted.length * 0.6)) return [];
  const joined = (at: number) => at - (text.slice(0, at).split('\0').length - 1);
  return found.map(({ from: at, to }) => ({ from: joined(at), to: joined(to) }));
}
