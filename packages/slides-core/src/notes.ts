/**
 * Structured speaker notes stored as plain markdown-compatible text inside `<aside>`.
 *
 * Supports inline bold (`**text**` or `<b>text</b>`), italic (`*text*` or `<i>text</i>`),
 * bold-italic (`***text***`), and nested bullet (`- `, `* `, `• `) or numbered (`1. `) lists
 * up to 4 levels deep while preserving plain text readability and search/replace offsets.
 */

export interface NoteRun {
  text: string;
  bold?: true;
  italic?: true;
}

export interface NoteLine {
  runs: NoteRun[];
  list: 'bullet' | 'number' | null;
  level: number;
  mark: string;
  n: number;
  first: number | null;
}

export const MAX_NOTE_LEVEL = 4;

const BULLET_GLYPHS = ['\u2022', '\u25e6', '\u25aa\ufe0e'] as const;
const MARKER_START = /^ *(?:[-\u2022*]|\d{1,3}\.) /;
const ESCAPED_MARKER = /^( *(?:\d{1,3})?)\\([-\u2022.](?= ))/;
const SENTINEL_STAR = '\ufdd0';

function normalizeSpaces(raw: string): string {
  return raw.replace(
    /[\t\r\f]|(?<!\S)\u00a0|\u00a0(?!\S)|(?<=^\s*(?:[-\u2022*]|\d{1,3}\.))\u00a0/gm,
    ' ',
  );
}

function stripMarkerEscape(line: string): string {
  let i = 0;
  while (i < line.length && line[i] === ' ') i++;
  if (line.startsWith('\\* ', i)) return `${line.slice(0, i)}* ${line.slice(i + 3)}`;
  return line.replace(ESCAPED_MARKER, '$1$2');
}

/** Removes trailing blank or marker-only lines and leading blank line. */
export function trimNotes(raw: string): string {
  const rows = normalizeSpaces(raw).split('\n');
  while (rows.length > 0) {
    const tail = rows[rows.length - 1]!.replaceAll('\u00a0', ' ').replace(MARKER_START, '').trim();
    if (tail !== '') break;
    rows.pop();
  }
  return rows.join('\n').replace(/^\s*\n/, '').trimEnd();
}

const OPEN_BOUNDARY = "^|[\\s\\\\\\p{Ps}\\u2014\\u00a1\\u00bf]|(?<!\\S)[\"'\\p{Pi}\\p{Pf}]";
const BEFORE_STRONG = '(?<![\\w\\u00c0-\\u052f\\u1e00-\\u1eff)]\\*{0,2})';
const MIDWORD_STAR = new RegExp(`(?<!\\*|${OPEN_BOUNDARY})\\*(?=[\\p{L}\\p{N}_])`, 'gu');

function emphasisPattern(before: string, delim: string): string {
  return `(${before}${delim}(?!\\s)([^*]+)(?<!\\s)(?:(?<!\\d)${delim}|${delim}(?!\\*?\\d)))`;
}

const EMPHASIS_RE = new RegExp(
  [
    emphasisPattern(BEFORE_STRONG, '\\*{3}'),
    emphasisPattern(BEFORE_STRONG, '\\*{2}'),
    emphasisPattern(`(?<=${OPEN_BOUNDARY}|\\*{3})`, '\\*'),
  ].join('|'),
  'gu',
);

function splitInlineTag(text: string, tag: 'b' | 'i'): Array<{ text: string; tagged: boolean }> {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const out: Array<{ text: string; tagged: boolean }> = [];
  let pos = 0;
  while (pos < text.length) {
    const start = text.indexOf(open, pos);
    if (start < 0) {
      out.push({ text: text.slice(pos), tagged: false });
      break;
    }
    const end = text.indexOf(close, start + open.length);
    if (end < 0) {
      out.push({ text: text.slice(pos), tagged: false });
      break;
    }
    const inner = text.slice(start + open.length, end);
    const nestedOpen = inner.lastIndexOf(open);
    if (nestedOpen >= 0) {
      const realStart = start + open.length + nestedOpen;
      if (realStart > pos) out.push({ text: text.slice(pos, realStart), tagged: false });
      const body = text.slice(realStart + open.length, end);
      if (body) out.push({ text: body, tagged: true });
      else out.push({ text: open + close, tagged: false });
      pos = end + close.length;
      continue;
    }
    if (start > pos) out.push({ text: text.slice(pos, start), tagged: false });
    if (inner) out.push({ text: inner, tagged: true });
    else out.push({ text: open + close, tagged: false });
    pos = end + close.length;
  }
  return out;
}

function unescapeTagGuards(text: string): string {
  return text
    .replaceAll('<\u200cb>', '<b>')
    .replaceAll('<\u200c/b>', '</b>')
    .replaceAll('<\u200ci>', '<i>')
    .replaceAll('<\u200c/i>', '</i>');
}

function stripPrivateSentinels(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const cp = text.charCodeAt(i);
    if (cp >= 0xfdd0 && cp <= 0xfdd4) continue;
    out += text[i];
  }
  return out;
}

function maskMidwordStars(text: string): string {
  return text.replace(MIDWORD_STAR, SENTINEL_STAR);
}

function emphasisSignature(text: string): string {
  return (maskMidwordStars(text).match(EMPHASIS_RE) ?? []).map((s) => s.replaceAll(SENTINEL_STAR, '*')).join();
}

/** Parses one line of note text into bold/italic runs. */
export function parseNoteRuns(raw: string): NoteRun[] {
  const escaped = raw.replace(/\\\*/g, SENTINEL_STAR);
  const useEscaped = raw.includes('\\*') && emphasisSignature(raw) !== emphasisSignature(escaped);
  const prepared = maskMidwordStars(useEscaped ? escaped : raw);

  const starRuns: NoteRun[] = [];
  let cursor = 0;
  for (const match of prepared.matchAll(EMPHASIS_RE)) {
    const start = match.index ?? 0;
    if (start > cursor) starRuns.push({ text: prepared.slice(cursor, start) });
    const entry: NoteRun = { text: match[2] ?? match[4] ?? match[6] ?? '' };
    if (match[2] || match[4]) entry.bold = true;
    if (match[2] || match[6]) entry.italic = true;
    starRuns.push(entry);
    cursor = start + match[0].length;
  }
  if (cursor < prepared.length) starRuns.push({ text: prepared.slice(cursor) });

  let runs = starRuns;
  for (const [tag, flag] of [
    ['b', 'bold'],
    ['i', 'italic'],
  ] as const) {
    const expanded: NoteRun[] = [];
    for (const run of runs) {
      for (const seg of splitInlineTag(run.text, tag)) {
        if (!seg.text) continue;
        expanded.push(seg.tagged ? { ...run, text: seg.text, [flag]: true } : { ...run, text: seg.text });
      }
    }
    runs = expanded;
  }

  return runs.map((run) => ({
    ...run,
    text: unescapeTagGuards(run.text).replaceAll(SENTINEL_STAR, '*'),
  }));
}

/** Plain text content of one parsed note line. */
export function noteLineText(line: Pick<NoteLine, 'runs'>): string {
  return line.runs.map((run) => run.text).join('');
}

/** Parses full speaker notes string into structured lines with list levels and numbers. */
export function parseNoteLines(raw: string): NoteLine[] {
  const indents: number[] = [];
  let activeChain: NoteLine[] = [];

  return normalizeSpaces(raw)
    .split('\n')
    .map((lineRaw) => {
      const cleaned = stripPrivateSentinels(lineRaw);
      const match = /^( *)(?:([-\u2022*])|(\d{1,3})\.) (.*)$/.exec(cleaned);
      const indent = match?.[1]?.length ?? 0;
      if (!match || (indent > 0 && indents.length === 0)) {
        indents.length = 0;
        const first = activeChain[0]?.list === 'number' ? null : 0;
        activeChain = [];
        const content = match ? cleaned : stripMarkerEscape(cleaned);
        return { runs: parseNoteRuns(content), list: null, level: 0, mark: '', n: 0, first };
      }

      while (indents.length > 0 && indents[indents.length - 1]! > indent) indents.pop();
      if (indents.length === 0 || (indents[indents.length - 1]! < indent && indents.length <= MAX_NOTE_LEVEL)) {
        indents.push(indent);
      }

      const depth = indents.length - 1;
      const isBullet = Boolean(match[2]);
      const orderNum = isBullet ? 0 : Number(match[3] ?? 0);
      const prior = activeChain[depth];
      let firstVal: number | null = orderNum;
      if (prior && prior.list === 'number') {
        firstVal = prior.n + 1 === orderNum ? prior.first : null;
      }
      const mark = isBullet ? BULLET_GLYPHS[depth % BULLET_GLYPHS.length]! : `${orderNum}.`;
      const item: NoteLine = {
        runs: parseNoteRuns(match[4] ?? ''),
        list: isBullet ? 'bullet' : 'number',
        level: depth,
        n: orderNum,
        first: firstVal,
        mark,
      };
      activeChain = activeChain.slice(0, depth);
      activeChain.push(item);
      return item;
    });
}

/** What it takes to write a line: its words, and its place in a list. */
export type NoteRow = Pick<NoteLine, 'runs' | 'list' | 'level' | 'n'>;

type EmphasisSpelling = (run: NoteRun, words: string) => string;

const inStars: EmphasisSpelling = ({ bold, italic }, words) => {
  const mark = `${bold ? '**' : ''}${italic ? '*' : ''}`;
  return mark + words + mark;
};

const inTags: EmphasisSpelling = ({ bold, italic }, words) => {
  const slanted = italic ? `<i>${words}</i>` : words;
  return bold ? `<b>${slanted}</b>` : slanted;
};

/** The ways to write a line's runs, the most readable first. */
function* noteSpellings(runs: readonly NoteRun[]): Generator<string> {
  for (const emphasize of [inStars, inTags]) {
    for (const star of ['*', '\\*']) {
      yield runs
        .map((run) => {
          const guarded = run.text.replace(/<(\/?[bi]>)/g, '<\u200c$1').replaceAll('*', star);
          return emphasize(run, guarded);
        })
        .join('');
    }
  }
}

/** Emphasis cannot open or close on a space, so the spaces at a run's edges are written outside it. */
function hugWords(runs: readonly NoteRun[]): NoteRun[] {
  const out: NoteRun[] = [];
  for (const run of runs) {
    if (!run.bold && !run.italic) {
      out.push({ ...run });
      continue;
    }
    const words = run.text.trim();
    const lead = run.text.length - run.text.trimStart().length;
    out.push(
      { text: run.text.slice(0, lead) },
      { ...run, text: words },
      { text: run.text.slice(lead + words.length) },
    );
  }
  return mergeAdjacentNoteRuns(out);
}

function sameRuns(a: readonly NoteRun[], b: readonly NoteRun[]): boolean {
  return (
    a.length === b.length &&
    a.every((run, i) => {
      const other = b[i]!;
      return run.text === other.text && !run.bold === !other.bold && !run.italic === !other.italic;
    })
  );
}

function escapeMarker(text: string): string {
  const marker = MARKER_START.exec(text)?.[0];
  if (!marker) return text;
  const sign = marker.length - 2;
  return `${text.slice(0, sign)}\\${text.slice(sign)}`;
}

function noteMarker({ list, level, n }: NoteRow): string {
  if (list === null) return '';
  return `${'  '.repeat(level)}${list === 'bullet' ? '-' : `${n}.`} `;
}

/**
 * One line as stored text. Emphasis takes the first spelling that reads back the same;
 * where none does, the line keeps its words and loses the emphasis.
 */
export function writeNoteLine(row: NoteRow): string {
  const marker = noteMarker(row);
  const wanted = hugWords(mergeAdjacentNoteRuns(row.runs));
  const words = noteLineText(row);
  for (const runs of [wanted, words ? [{ text: words }] : []]) {
    for (const spelling of noteSpellings(runs)) {
      const body = marker ? spelling : escapeMarker(spelling);
      const read = parseNoteRuns(marker ? body : stripMarkerEscape(body));
      if (sameRuns(mergeAdjacentNoteRuns(read), runs)) return marker + body;
    }
  }
  return marker + (marker ? words : escapeMarker(words));
}

/**
 * Lines as stored notes. An item goes at most one level below the item above it and a list
 * starts at the first level, or its indent would read back as words.
 */
export function serializeNoteLines(rows: readonly NoteRow[]): string {
  const levels: number[] = [];
  return rows
    .map((row) => {
      if (row.list === null) {
        const underList = levels.length > 0;
        levels.length = 0;
        const line = writeNoteLine(row);
        // Indented and under no list, a marker reads as words without an escape.
        return !underList && line.startsWith(' ') ? stripMarkerEscape(line) : line;
      }
      while (levels.length > 0 && levels[levels.length - 1]! > row.level) levels.pop();
      const deeper = levels.length === 0 || levels[levels.length - 1]! < row.level;
      if (deeper && levels.length <= MAX_NOTE_LEVEL) levels.push(row.level);
      return writeNoteLine({ ...row, level: levels.length - 1 });
    })
    .join('\n');
}

const INLINE_TAG = /<\/?[bi]>/y;

/** For a line's start and after each of its letters, the offset in the line as stored. */
function storedOffsets(source: string, line: NoteLine): number[] {
  const words = noteLineText(line);
  let at = line.list ? (MARKER_START.exec(source)?.[0].length ?? 0) : 0;
  const offsets = [at];
  for (let i = 0; i < words.length; i++) {
    let seek = at;
    while (seek < source.length) {
      INLINE_TAG.lastIndex = seek;
      const tag = INLINE_TAG.exec(source)?.[0];
      if (tag && !words.includes(tag)) seek += tag.length;
      else if (source[seek] === words[i]) break;
      else seek++;
    }
    if (seek < source.length) at = seek + 1;
    offsets.push(at);
  }
  return offsets;
}

/**
 * The notes as drawn: their text without marks or list markers, the parsed lines, and for each
 * offset of that text the offset it has in the stored notes.
 */
export function displayedNotes(raw: string): { text: string; lines: NoteLine[]; stored: number[] } {
  const lines = parseNoteLines(raw);
  const stored: number[] = [];
  let start = 0;
  normalizeSpaces(raw)
    .split('\n')
    .forEach((source, i) => {
      for (const offset of storedOffsets(source, lines[i]!)) stored.push(start + offset);
      start += source.length + 1;
    });
  return { text: lines.map(noteLineText).join('\n'), lines, stored };
}

/** Two offsets of the drawn notes, a caret when they are equal; the second may come first. */
export type NoteSpan = readonly [anchor: number, focus: number];

/**
 * A selection of the drawn notes as offsets in the stored ones. A range starts right before its
 * first letter, past a mark that opens there; its end, and a caret, stay right after the letter before.
 */
export function storedNoteSpan(raw: string, [anchor, focus]: NoteSpan): NoteSpan {
  const { text, stored } = displayedNotes(raw);
  const place = (drawn: number, other: number): number => {
    const startsRange = drawn < other && text[drawn] !== '\n';
    if (startsRange && stored[drawn + 1] !== undefined) return stored[drawn + 1]! - 1;
    return stored[drawn] ?? stored[stored.length - 1]!;
  };
  return [place(anchor, focus), place(focus, anchor)];
}

/** Where offsets in the stored notes are in the drawn ones. */
export function drawnNoteSpan(raw: string, [anchor, focus]: NoteSpan): NoteSpan {
  const { stored } = displayedNotes(raw);
  const place = (at: number): number => Math.max(0, stored.findLastIndex((offset) => offset <= at));
  return [place(anchor), place(focus)];
}

/** Notes whose spaces differ only in kind, or that are blank in different ways, are the same notes. */
export function sameNotes(a: string, b: string): boolean {
  return a === b || comparableNotes(a) === comparableNotes(b);
}

/** Spaces of every kind as plain ones, each letter keeping its offset. */
export function plainNoteSpaces(raw: string): string {
  return raw.replaceAll('\u00a0', ' ').replace(/[\t\r\f]/g, ' ');
}

function comparableNotes(raw: string): string {
  return raw.trim() === '' ? '' : plainNoteSpaces(raw);
}

/**
 * Replaces matching occurrences in the visible text of speaker notes while keeping
 * list markers and inline bold/italic formatting intact.
 */
export function replaceNoteWords(
  raw: string,
  query: string,
  replacement: string,
  options: { matchCase?: boolean; only?: ReadonlySet<number> } = {},
): { text: string; replaced: number } {
  if (!query) return { text: raw, replaced: 0 };
  const lines = parseNoteLines(raw);
  const needle = options.matchCase ? query : query.toLowerCase();
  let matchOrdinal = 0;
  let replaced = 0;

  const nextLines = lines.map((line) => {
    const plain = noteLineText(line);
    const hay = options.matchCase ? plain : plain.toLowerCase();
    const hits: Array<[number, number]> = [];
    let pos = 0;
    while (pos <= hay.length - needle.length) {
      const found = hay.indexOf(needle, pos);
      if (found < 0) break;
      const ord = matchOrdinal++;
      if (!options.only || options.only.has(ord)) {
        hits.push([found, found + query.length]);
        replaced++;
      }
      pos = found + Math.max(1, query.length);
    }
    if (hits.length === 0) return line;

    // Project replacements onto runs preserving formatting at each match's start offset.
    let runs = line.runs.map((r) => ({ ...r }));
    for (let h = hits.length - 1; h >= 0; h--) {
      const [start, end] = hits[h]!;
      const updated: NoteRun[] = [];
      let offset = 0;
      let inserted = false;
      for (const run of runs) {
        const runStart = offset;
        const runEnd = offset + run.text.length;
        offset = runEnd;
        if (runEnd <= start || runStart >= end) {
          updated.push(run);
          continue;
        }
        const before = run.text.slice(0, Math.max(0, start - runStart));
        const after = run.text.slice(Math.max(0, end - runStart));
        if (before) updated.push({ ...run, text: before });
        if (!inserted) {
          if (replacement) updated.push({ ...run, text: replacement });
          inserted = true;
        }
        if (after) updated.push({ ...run, text: after });
      }
      runs = mergeAdjacentNoteRuns(updated);
    }
    return { ...line, runs };
  });

  if (replaced === 0) return { text: raw, replaced: 0 };
  return { text: serializeNoteLines(nextLines), replaced };
}

function mergeAdjacentNoteRuns(runs: readonly NoteRun[]): NoteRun[] {
  const out: NoteRun[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const prev = out[out.length - 1];
    if (prev && Boolean(prev.bold) === Boolean(run.bold) && Boolean(prev.italic) === Boolean(run.italic)) {
      prev.text += run.text;
    } else {
      out.push({ ...run });
    }
  }
  return out;
}
