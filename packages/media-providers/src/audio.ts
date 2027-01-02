/** Audio and timing helpers the providers share: a WAV around raw PCM, words from character times, segments from words. */

import type { MediaWord, TranscriptSegment } from '@openartifactsai/protocol';

/** Seconds rounded to a thousandth. */
export const ms = (seconds: number): number => Math.round(seconds * 1000) / 1000;

/** A WAV file holding raw little-endian PCM (`bits` 16 by default). */
export function pcmToWav(pcm: Uint8Array, sampleRate: number, channels = 1, bits = 16): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const view = new DataView(out.buffer);
  const ascii = (at: number, text: string): void => {
    for (let i = 0; i < text.length; i++) out[at + i] = text.charCodeAt(i);
  };
  const blockAlign = (channels * bits) / 8;
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bits, true);
  ascii(36, 'data');
  view.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

/** Characters written without spaces between words (Chinese, Japanese): each is a word of its own. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const PUNCTUATION = /^[\p{P}\p{S}]$/u;

/**
 * Words with their times from each character's start and end (a vendor's alignment): split on white space, a character
 * of a script written without spaces a word of its own, punctuation kept with the word before it.
 */
export function wordsFromCharacters(characters: readonly string[], starts: readonly number[], ends: readonly number[]): MediaWord[] {
  const words: MediaWord[] = [];
  let text = '';
  let start = 0;
  let end = 0;
  const flush = (): void => {
    if (text.trim()) words.push({ text, start: ms(start), end: ms(Math.max(end, start)) });
    text = '';
  };
  for (let i = 0; i < characters.length; i++) {
    const char = characters[i] ?? '';
    const s = starts[i] ?? end;
    const e = ends[i] ?? s;
    if (!char || /^\s+$/u.test(char)) {
      flush();
      continue;
    }
    if (PUNCTUATION.test(char) && !text && words.length) {
      // Punctuation after a space-less word: it belongs to the word before.
      const last = words[words.length - 1]!;
      last.text += char;
      last.end = ms(Math.max(last.end, e));
      continue;
    }
    if (UNSPACED.test(char)) {
      flush();
      text = char;
      start = s;
      end = e;
      flush();
      continue;
    }
    if (!text) start = s;
    text += char;
    end = e;
  }
  flush();
  return words;
}

/** A token of a transcript with times: a word, or the space between two. */
export interface TimedToken {
  text: string;
  start: number;
  end: number;
  /** `word`, `spacing`, or something to leave out (`audio_event`). */
  type?: string;
}

const SENTENCE_END = /[.!?。！？…][\s"'”’)\]」』]*$/u;

/**
 * Segments from a transcript's tokens: a new segment after a word that ends a sentence, or where more than `gap`
 * seconds of silence lie between two words. With `withWords`, each segment carries its words.
 */
export function segmentsFromTokens(tokens: readonly TimedToken[], withWords: boolean, gap = 1): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  let current: { start: number; end: number; text: string; words: MediaWord[] } | null = null;
  let spacing = '';
  const close = (): void => {
    if (current && current.text.trim()) {
      segments.push({ start: ms(current.start), end: ms(current.end), text: current.text.trim(), ...(withWords ? { words: current.words } : {}) });
    }
    current = null;
    spacing = '';
  };
  for (const token of tokens) {
    const type = token.type ?? 'word';
    if (type === 'spacing') {
      if (current) spacing += token.text;
      continue;
    }
    if (type !== 'word' || !token.text.trim()) continue;
    if (current && token.start - current.end > gap) close();
    if (!current) {
      current = { start: token.start, end: token.end, text: '', words: [] };
      spacing = '';
    }
    current.text += (current.text ? spacing || '' : '') + token.text;
    spacing = '';
    current.end = Math.max(current.end, token.end);
    current.words.push({ text: token.text.trim(), start: ms(token.start), end: ms(token.end) });
    if (SENTENCE_END.test(token.text)) close();
  }
  close();
  return segments;
}

/** Each word given to the segment it starts in (both in time order); a word before every segment goes to the first. */
export function assignWords(segments: TranscriptSegment[], words: readonly MediaWord[]): TranscriptSegment[] {
  if (!segments.length) return segments;
  const out = segments.map((segment) => ({ ...segment, words: [] as MediaWord[] }));
  let at = 0;
  for (const word of words) {
    while (at + 1 < out.length && word.start >= out[at + 1]!.start - 0.01) at++;
    out[at]!.words.push(word);
  }
  return out;
}

/** A BCP 47 tag's language (`zh-CN` → `zh`), what the vendors take. */
export const primaryLanguage = (tag: string): string => tag.split(/[-_]/)[0]!.toLowerCase();

/** Languages by the names Whisper answers with, and the three-letter codes others do, as BCP 47 tags. */
const LANGUAGES: Record<string, string> = {
  english: 'en', eng: 'en', chinese: 'zh', zho: 'zh', cmn: 'zh', japanese: 'ja', jpn: 'ja', korean: 'ko', kor: 'ko',
  spanish: 'es', spa: 'es', french: 'fr', fra: 'fr', fre: 'fr', german: 'de', deu: 'de', ger: 'de', italian: 'it', ita: 'it',
  portuguese: 'pt', por: 'pt', russian: 'ru', rus: 'ru', arabic: 'ar', ara: 'ar', hindi: 'hi', hin: 'hi', dutch: 'nl', nld: 'nl',
  turkish: 'tr', tur: 'tr', polish: 'pl', pol: 'pl', swedish: 'sv', swe: 'sv', indonesian: 'id', ind: 'id', vietnamese: 'vi',
  vie: 'vi', thai: 'th', tha: 'th', ukrainian: 'uk', ukr: 'uk', greek: 'el', ell: 'el', hebrew: 'he', heb: 'he', czech: 'cs',
  ces: 'cs', danish: 'da', dan: 'da', finnish: 'fi', fin: 'fi', norwegian: 'no', nor: 'no', hungarian: 'hu', hun: 'hu',
  romanian: 'ro', ron: 'ro', malay: 'ms', msa: 'ms', persian: 'fa', fas: 'fa', cantonese: 'yue', yue: 'yue',
};

/** A vendor's name or code of a language as a BCP 47 tag, or undefined when it is not one known. */
export function languageTag(said: unknown): string | undefined {
  if (typeof said !== 'string' || !said.trim()) return undefined;
  const value = said.trim();
  if (/^[a-z]{2}(?:-[A-Za-z0-9]{2,8})*$/.test(value)) return value;
  return LANGUAGES[value.toLowerCase()];
}
