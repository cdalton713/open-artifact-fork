import { splitSeenAndUnseen } from '../clipboard/paste-that-waits.ts';
import type { PieceOfPastedText } from '../clipboard/paste-that-waits.ts';
import { sanitizeCellText, TEXT_PREFIX_QUOTE } from '../model/cell-text.ts';
import { sqlTokens } from './sql-tokens.ts';
import type { SqlEscaping, SqlToken, SqlTokenKindOfText } from './sql-tokens.ts';

/** A token that is not a space, with the space before it and how many brackets hold it. */
export interface PlacedSqlToken {
  kind: SqlTokenKindOfText;
  text: string;
  before: string;
  depth: number;
}
/** How a piece of SQL is coloured when shown as code. */
export type SqlCodeKind = 'keyword' | 'number' | 'function' | 'string' | 'comment' | 'placeholder';
/** A piece of shown code: the pasted-text piece it is, and how it is coloured. */
export type PieceOfCode = PieceOfPastedText & { kind?: SqlCodeKind | undefined };

export function sqlWordKind(word: string, next: SqlToken | PlacedSqlToken | undefined): SqlCodeKind | undefined {
  if (isSqlKeyword(word)) return 'keyword';
  if (isSqlLiteralWord(word)) return 'number';
  return next?.text === '(' ? 'function' : void 0;
}
export function sqlTokenKind(token: SqlToken, next: SqlToken | undefined): SqlCodeKind | undefined {
  if (token.kind === 'word') return sqlWordKind(token.text, next);
  if (token.kind === 'space' || token.kind === 'punct') return;
  return token.kind === 'name' ? 'string' : token.kind;
}
export function isWellFormedSqlToken(token: SqlToken, next: SqlToken | undefined): boolean {
  if (token.open === true) return false;
  return token.kind !== 'punct' || (SQL_PUNCTUATION.has(token.text) && !(token.text === '/' && next?.text === '/'));
}
export function sqlTokensWithDepth(tokens: SqlToken[]): PlacedSqlToken[] | null {
  let placed: PlacedSqlToken[] = [],
    closersAwaited: string[] = [],
    spaceBefore = '';
  for (let [index, token] of tokens.entries()) {
    if (token.kind === 'space') {
      spaceBefore = token.text;
      continue;
    }
    if (!isWellFormedSqlToken(token, tokens[index + 1])) return null;
    if (Object.values(SQL_CLOSING_BRACKETS).includes(token.text) && closersAwaited.pop() !== token.text) return null;
    if (
      (placed.push({
        kind: token.kind,
        text: token.text,
        before: spaceBefore,
        depth: closersAwaited.length,
      }),
      token.kind === 'punct' && Object.hasOwn(SQL_CLOSING_BRACKETS, token.text))
    )
      closersAwaited.push(SQL_CLOSING_BRACKETS[token.text]!);
    spaceBefore = '';
  }
  return closersAwaited.length === 0 ? placed : null;
}
export function sqlTokensOfAnyEscaping(text: string, escaping: SqlEscaping | undefined): SqlToken[] | null {
  if (escaping !== void 0) return sqlTokens(text, escaping);
  let [first = [], ...others] = SQL_ESCAPINGS.map((each) => sqlTokens(text, each));
  return others.every((tokens) => areSameSqlTokens(first, tokens)) ? first : null;
}
export function isStartOfSqlJoin(tokens: PlacedSqlToken[], index: number): boolean {
  if (SQL_JOIN_WORDS.has(sqlWordOf(tokens[index - 1]))) return false;
  let at = index;
  while (SQL_JOIN_WORDS.has(sqlWordOf(tokens[at]))) at++;
  return sqlWordOf(tokens[at]) === 'JOIN';
}
export function sqlClauseAt(tokens: PlacedSqlToken[], index: number): string | null {
  let word = sqlWordOf(tokens[index]),
    [before, after] = [tokens[index - 1], tokens[index + 1]];
  if (before?.text === '.' || sqlWordOf(before) === 'AS' || (word === 'EXCEPT' && before?.text === '*')) return '';
  let clause = SQL_CLAUSE_WORDS.has(word) ? word : '';
  if (word === 'WITH' && index === 0) clause = word;
  if ((word === 'GROUP' || word === 'ORDER') && sqlWordOf(after) === 'BY') clause = word;
  if ((word === 'JOIN' || SQL_JOIN_WORDS.has(word)) && isStartOfSqlJoin(tokens, index)) clause = 'JOIN';
  let isAmongCommas = before?.text === ',' || after?.text === ',' || (word === 'FROM' && sqlWordOf(before) === 'DISTINCT');
  return clause !== '' && isAmongCommas ? null : clause;
}
export function hasSqlAndInsideClause(tokens: PlacedSqlToken[], index: number): boolean {
  for (let at = index + 1; at < tokens.length; at++) {
    if (tokens[at]!.depth > 0) continue;
    if (sqlClauseAt(tokens, at) !== '') return false;
    if (SQL_WORDS_TAKING_AND.has(sqlWordOf(tokens[at]))) return true;
  }
  return false;
}
export function sqlLineBreaks(tokens: PlacedSqlToken[]): Map<PlacedSqlToken, string> | null {
  let breaks = new Map<PlacedSqlToken, string>(),
    clause = '',
    keepsAndOnLine = false,
    breaksAfterSelectItem = false;
  for (let index = 0; index < tokens.length; index++) {
    let token = tokens[index]!;
    if (token.depth > 0) continue;
    let word = sqlWordOf(token),
      clauseHere = sqlClauseAt(tokens, index);
    if (clauseHere === null) return null;
    let isSelectQuantifier = SQL_SELECT_QUANTIFIERS.has(word) && sqlWordOf(tokens[index - 1]) === 'SELECT',
      isConditionJoiner = SQL_CONDITION_CLAUSES.has(clause) && !keepsAndOnLine && (word === 'AND' || word === 'OR');
    if (clauseHere !== '')
      ((clause = clauseHere), (keepsAndOnLine = SQL_CONDITION_CLAUSES.has(clause) && hasSqlAndInsideClause(tokens, index)), breaks.set(token, '\n'));
    else if ((breaksAfterSelectItem && !isSelectQuantifier) || isConditionJoiner) breaks.set(token, '\n' + SQL_INDENT);
    let isCommaOnLine = token.text === ',' && !token.before.includes('\n');
    breaksAfterSelectItem = clause === 'SELECT' && (isCommaOnLine || word === 'SELECT' || isSelectQuantifier);
  }
  return breaks;
}
export function laidOutSql(text: string, escaping?: SqlEscaping): string {
  let tokens = sqlTokensOfAnyEscaping(text, escaping),
    placed = tokens === null ? null : sqlTokensWithDepth(tokens);
  if (tokens === null || placed === null) return text;
  let withoutComments = placed.filter((token) => token.kind !== 'comment'),
    semicolonAt = withoutComments.findIndex((token) => token.text === ';'),
    breaks =
      ['SELECT', 'WITH'].includes(sqlWordOf(withoutComments[0])) && (semicolonAt === -1 || semicolonAt === withoutComments.length - 1)
        ? sqlLineBreaks(withoutComments)
        : null;
  if (breaks === null) return text;
  let spaceBefore = (token: PlacedSqlToken, isFirst: boolean): string => {
      if (isFirst || token.before === '') return '';
      return breaks.get(token) ?? token.before;
    },
    laidOut = placed.map((token, index) => spaceBefore(token, index === 0) + token.text).join(''),
    tokensAfter = sqlTokens(laidOut, escaping ?? SQL_ESCAPINGS[0]).filter((token) => token.kind !== 'space');
  return areSameSqlTokens(
    tokensAfter,
    tokens.filter((token) => token.kind !== 'space'),
  )
    ? laidOut
    : text;
}
export function sqlCodePieces(text: string): PieceOfCode[] | null {
  let tokens = sqlTokensOfAnyEscaping(laidOutSql(text), void 0) ?? [],
    firstWord = tokens.find(({ kind }) => kind !== 'space' && kind !== 'comment');
  if (!SQL_QUERY_START.test(firstWord?.text ?? '')) return null;
  if (LONE_CARRIAGE_RETURN.test(text) || !tokens.every((token, index) => isWellFormedSqlToken(token, tokens[index + 1]))) return null;
  let offset = 0;
  return tokens.flatMap((token, index): PieceOfCode[] => {
    let from = offset;
    if (((offset += token.text.length), token.kind === 'space')) return [{ from, seen: token.text }];
    let kind = sqlTokenKind(token, tokens[index + 1]),
      pieces: PieceOfCode[] = [];
    for (let piece of splitSeenAndUnseen(token.text)) pieces.push({ ...piece, from: from + piece.from, kind });
    return pieces;
  });
}
/** SQL as text safe to paste into cells: a line that would read as a formula starts with an empty comment where SQL allows one, with a quote otherwise. */
export function sqlSafeForCopy(sql: string): string {
  let text = sanitizeCellText(sql);
  let tokenStarts = new Set<number>();
  let offset = 0;
  for (let token of sqlTokensOfAnyEscaping(text, undefined) ?? []) {
    let startsInToken = token.kind === 'space' ? token.text.length : 1;
    for (let step = 0; step < startsInToken; step++) tokenStarts.add(offset + step);
    offset += token.text.length;
  }
  return text.replaceAll(SQL_FORMULA_LINE_START, (_lineStart: string, at: number) =>
    tokenStarts.has(at) ? SAFE_SQL_LINE_PREFIX : TEXT_PREFIX_QUOTE,
  );
}
export const SQL_KEYWORDS = new Set(
  'ALL AND AS ASC BETWEEN BY CASE CROSS DESC DISTINCT ELSE END EXCEPT EXISTS FROM FULL GROUP HAVING IN INNER INTERSECT INTERVAL IS JOIN LEFT LIKE LIMIT NOT OFFSET ON OR ORDER OUTER OVER PARTITION QUALIFY RIGHT SELECT THEN UNION USING WHEN WHERE WINDOW WITH'.split(
    ' ',
  ),
);
export const SQL_LITERAL_WORDS = new Set(['TRUE', 'FALSE', 'NULL']);
export const isSqlKeyword = (word: string): boolean => SQL_KEYWORDS.has(word.toUpperCase());
export const isSqlLiteralWord = (word: string): boolean => SQL_LITERAL_WORDS.has(word.toUpperCase());
export const SQL_INDENT = '  ';
export const SQL_ESCAPINGS: [SqlEscaping, ...SqlEscaping[]] = ['backslash', 'spark', 'doubled'];
export const SQL_PUNCTUATION = new Set('(),.;*+-/%=<>!|&^~:[]@?');
export const SQL_CLOSING_BRACKETS: Record<string, string> = { '(': ')', '[': ']' };
export const SQL_CLAUSE_WORDS = new Set(['SELECT', 'FROM', 'WHERE', 'HAVING', 'QUALIFY', 'LIMIT', 'UNION', 'INTERSECT', 'EXCEPT']);
export const SQL_JOIN_WORDS = new Set(['INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'CROSS', 'NATURAL', 'ASOF', 'SEMI', 'ANTI']);
export const SQL_CONDITION_CLAUSES = new Set(['WHERE', 'JOIN', 'HAVING', 'QUALIFY']);
export const SQL_SELECT_QUANTIFIERS = new Set(['DISTINCT', 'ALL']);
export const SQL_WORDS_TAKING_AND = new Set(['BETWEEN', 'CASE']);
export const areSameSqlTokens = (first: SqlToken[], second: SqlToken[]): boolean =>
  first.length === second.length &&
  first.every((token, index) => token.kind === second[index]?.kind && token.text === second[index]?.text && token.open === second[index]?.open);
export const sqlWordOf = (token: SqlToken | PlacedSqlToken | undefined): string => (token?.kind === 'word' ? token.text.toUpperCase() : '');
export const SQL_QUERY_START = /^(?:select|with)$/i;
export const LONE_CARRIAGE_RETURN = /\r(?!\n)/;
export let SQL_FORMULA_LINE_START =
  /(?<=^|[\t\n\r\u2028\u2029])(?=(?:['"]|[^\S\t\n\r])*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20])/g;
export let SAFE_SQL_LINE_PREFIX = '/**/';
