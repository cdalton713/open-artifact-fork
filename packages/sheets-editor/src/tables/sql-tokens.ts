/** How a dialect of SQL escapes a quote inside a quoted text. */
export type SqlEscaping = 'backslash' | 'spark' | 'doubled';
/** What a run of SQL is, as the tokenizer cuts it. */
export type SqlTokenKindOfText = 'punct' | 'space' | 'comment' | 'name' | 'string' | 'word' | 'number' | 'placeholder';
export interface SqlToken {
  kind: SqlTokenKindOfText;
  text: string;
  /** `true` when a comment or a quoted text runs to the end without closing. */
  open?: boolean;
}

export function sqlPlaceholderEnd(text: string, at: number): number {
  return ((SQL_PLACEHOLDER_STICKY.lastIndex = at), SQL_PLACEHOLDER_STICKY.test(text) ? SQL_PLACEHOLDER_STICKY.lastIndex : -1);
}
export function sqlQuotedEnd(text: string, at: number, quote: string, escaping: SqlEscaping, isRaw: boolean): number {
  let closing = escaping === 'backslash' && quote !== '`' && text.startsWith(quote + quote + quote, at) ? quote + quote + quote : quote,
    takesBackslash = escaping !== 'doubled' && !isRaw;
  for (let index = at + closing.length; index < text.length; index++)
    if (takesBackslash && text[index] === '\\') index++;
    else if (text.startsWith(closing, index)) return index + closing.length;
  return -1;
}
/** SQL cut into tokens. `#` starts a comment in the backslash dialects alone: PostgreSQL has operators that start with it (`#>`, `#>>`, `#-`). */
export function tokenizeSql(text: string, escaping: SqlEscaping, takesPlaceholders: boolean): SqlToken[] {
  let tokens: SqlToken[] = [],
    length = text.length,
    at = 0,
    lineEnd = (from: number): number => {
      let index = from;
      while (index < length && text[index] !== '\n' && text[index] !== '\r') index++;
      return index;
    };
  while (at < length) {
    let character = text[at],
      ahead = text.slice(at, at + 256),
      kind: SqlTokenKindOfText = 'punct',
      end = at + 1,
      isOpen = false,
      space = SQL_SPACE.exec(ahead)?.[0];
    if (space !== void 0) {
      ((kind = 'space'), (end = at + space.length));
      while (end < length && SQL_SPACE.test(text[end]!)) end++;
    } else if ((character === '-' && text[at + 1] === '-') || (character === '#' && escaping === 'backslash')) ((kind = 'comment'), (end = lineEnd(at)));
    else if (character === '/' && text[at + 1] === '*') {
      kind = 'comment';
      let close = text.indexOf('*/', at + 2);
      ((isOpen = close === -1), (end = isOpen ? length : close + 2));
    } else if (character === "'" || character === '"' || character === '`') {
      kind = character === '`' ? 'name' : 'string';
      let isRaw = escaping === 'spark' && (character === '`' || /^[rR]$/.test(tokens.at(-1)?.text ?? '')),
        close = sqlQuotedEnd(text, at, character, escaping, isRaw);
      ((isOpen = close === -1), (end = isOpen ? length : close));
    } else if (SQL_WORD_START.test(ahead)) {
      ((kind = 'word'), (end = at + 1));
      while (end < length && /[A-Za-z0-9_]/.test(text[end]!)) end++;
    } else if (SQL_NUMBER.test(ahead)) ((kind = 'number'), (end = at + SQL_NUMBER.exec(ahead)![0].length));
    else if (takesPlaceholders && sqlPlaceholderEnd(text, at) !== -1) ((kind = 'placeholder'), (end = sqlPlaceholderEnd(text, at)));
    (tokens.push(isOpen ? { kind, text: text.slice(at, end), open: isOpen } : { kind, text: text.slice(at, end) }), (at = end));
  }
  return tokens;
}
export const SQL_PLACEHOLDER_PATTERN = new RegExp('\\{\\{[ \\t]*([A-Za-z_][A-Za-z0-9_]{0,63})[ \\t]*\\}\\}');
export const SQL_PLACEHOLDER_ALONE_PATTERN = new RegExp('^[ \\t]*' + SQL_PLACEHOLDER_PATTERN.source + '[ \\t]*$');
export const SQL_WORD_START = /^[A-Za-z_][A-Za-z0-9_]*/;
export const SQL_NUMBER = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/;
export const SQL_SPACE = /^[ \t\r\n]+/;
export const SQL_PLACEHOLDER_STICKY = new RegExp(SQL_PLACEHOLDER_PATTERN.source, 'y');
export const sqlTokens = (text: string, escaping: SqlEscaping = 'backslash'): SqlToken[] => tokenizeSql(text, escaping, true);
