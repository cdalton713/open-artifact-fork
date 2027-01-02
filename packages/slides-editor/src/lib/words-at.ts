/** The words that touch a caret in `text`, as offsets, the one after the caret first. Spaces and punctuation are not words. */
export function wordsAt(text: string, caret: number): { start: number; end: number }[] {
  if (typeof Intl.Segmenter !== 'function') return [];
  const parts = Array.from(new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text));
  return parts
    .filter(({ isWordLike, index, segment }) => isWordLike && index <= caret && caret <= index + segment.length)
    .map(({ index, segment }) => ({ start: index, end: index + segment.length }))
    .reverse();
}
