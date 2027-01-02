import type { Node as PMNode } from 'prosemirror-model';

/** Han, kana and Hangul: scripts whose characters fill the whole em square. */
const SQUARE = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]/gu;
const KANA = /[぀-ヿ]/u;
const HANGUL = /[가-힯]/u;
const LATIN = /[A-Za-z]/g;
/** How much of the text is read: enough to tell, little enough for every keystroke. */
const SAMPLE = 4000;

export type CjkScript = 'zh' | 'ja' | 'ko';

const known = new WeakMap<PMNode, CjkScript | null>();

/**
 * Whether a doc is written mostly in Chinese, Japanese or Korean, from its first 4000 characters: at least one such
 * character for every two Latin letters (a word of English takes about as much room as two or three of them). Pure.
 */
export function cjkScript(doc: PMNode): CjkScript | null {
  const cached = known.get(doc);
  if (cached !== undefined) return cached;
  let text = '';
  doc.descendants(node => {
    if (text.length >= SAMPLE) return false;
    if (node.isText) text += node.text;
    return true;
  });
  const square = text.match(SQUARE)?.length ?? 0;
  const latin = text.match(LATIN)?.length ?? 0;
  let result: CjkScript | null = null;
  if (square > 0 && square * 2 >= latin) {
    result = KANA.test(text) ? 'ja' : HANGUL.test(text) ? 'ko' : 'zh';
  }
  known.set(doc, result);
  return result;
}

export const squareScript = (doc: PMNode): boolean => cjkScript(doc) !== null;

/**
 * The text's own attributes that follow its words: `data-script="cjk"` (and `data-cjk="zh" | "ja" | "ko"`) when it is
 * mostly CJK, so text.css sets looser leading, appropriate CJK glyphs and optical punctuation.
 */
export const scriptAttributes = (doc: PMNode): Record<string, string> => {
  const script = cjkScript(doc);
  return script ? { 'data-script': 'cjk', 'data-cjk': script } : {};
};
