/** Emoji by short name, for the `:name` picker and for names typed out, and where in a line the picker may open. */
import { gemoji } from 'gemoji';

export interface EmojiHit {
  code: string;
  emoji: string;
}

/** The most used ones, which lead the names that match a query equally well. */
const COMMON = [
  ...['👍', '❤️', '🎉', '👀', '😄', '🚀', '✅', '😂', '😍', '🤣', '😊', '🙏', '💕', '😭', '😘', '😅', '👏', '😁', '♥️', '🔥', '💔', '💖', '💙', '😢', '🤔', '😆', '🙄', '💪', '😉'],
  ...['☺️', '👌', '🤗', '💜', '😔', '😎', '😇', '🌹', '🤦', '💞', '✌️', '✨', '🤷', '😱', '😌', '🌸', '🙌', '😋', '💗', '💚', '😏', '💛', '🙂', '💓', '🤩', '😀', '🖤', '😃', '💯'],
  ...['🙈', '👇', '🎶', '😒', '🤭', '❣️', '➕'],
];

/** Names chats and other apps have for some of them, the ones the picker shows when several match. */
const ALSO_NAMED = {
  thinking_face: '🤔',
  face_with_monocle: '🧐',
  large_yellow_circle: '🟡',
  large_green_circle: '🟢',
  medal: '🏅',
  check: '✅',
  shipit: '🚢',
};

const NAMED = new Map([...Object.entries(ALSO_NAMED), ...gemoji.flatMap(({ emoji, names }) => names.map((name): [string, string] => [name, emoji]))]);

export const emojiNamed = (name: string): string | null => NAMED.get(name) ?? null;

let codes: (EmojiHit & { common: number })[] | null = null;

const allCodes = () =>
  (codes ??= Array.from(NAMED, ([code, emoji]) => {
    const place = COMMON.indexOf(emoji);
    return { code, emoji, common: place < 0 ? COMMON.length : place };
  }));

const EXACT = 0;
const STARTS = 1;
const INSIDE = 2;

function closeness(code: string, wanted: string): number | null {
  if (code.startsWith(wanted)) return code === wanted ? EXACT : STARTS;
  return code.includes(`_${wanted}`) ? INSIDE : null;
}

/**
 * The emoji named by a query, each once: the exact name, names starting with it, then names with a later word starting
 * with it. Nothing when only later words do: those names are not what is being typed.
 */
export function searchEmoji(query: string, limit = 50): EmojiHit[] {
  const wanted = query.toLowerCase();
  if (!wanted) return [];
  const found = allCodes().flatMap(hit => {
    const rank = closeness(hit.code, wanted);
    return rank === null ? [] : [{ hit, rank }];
  });
  found.sort((a, b) => a.rank - b.rank || a.hit.common - b.hit.common);
  if (found[0]?.rank === INSIDE) return [];
  const each = new Map<string, EmojiHit>();
  for (const { hit } of found) if (!each.has(hit.emoji)) each.set(hit.emoji, { code: hit.code, emoji: hit.emoji });
  return [...each.values()].slice(0, limit);
}

/** Text in a script written without spaces, or one of its full-width signs: the next word starts right after it. */
export const endsUnspaced = (before: string): boolean =>
  /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}\uff01-\uff0f\uff1a-\uff20]$/u.test(before);

const OPENS_WORD = /(?:^|[\s\ufffc([{"'“‘\ufe0f]|\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator})$/u;

/** Whether `:name` right after this text is the name of an emoji, not the middle of a word or a time. */
export const emojiMayFollow = (before: string): boolean => OPENS_WORD.test(before) || endsUnspaced(before);
