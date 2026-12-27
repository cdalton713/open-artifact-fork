/** What a renderer says is wrong with a source, in one line, and where. */

export interface ErrorPlace {
  position: number;
  length: number;
}

export interface RenderError {
  message: string;
  at: ErrorPlace | null;
}

/** The place in the text of a line (from 1) and a column (from 0). */
export function placeOf(source: string, line: number, column: number): number {
  const lines = source.split('\n');
  const before = lines.slice(0, Math.max(0, line - 1)).reduce((sum, each) => sum + each.length + 1, 0);
  return Math.min(before + Math.max(0, column), source.length);
}

/** The first line of a parser's report, and what it expected instead. */
export function shortReport(report: string): string {
  const lines = report.split('\n').map(line => line.trim());
  const first = lines[0]!;
  const expected = lines.find(line => line.startsWith('Expecting'));
  if (!first) return expected ? `diagram parse error ${expected}` : 'diagram parse error';
  return expected && expected !== first ? `${first} ${expected}` : first;
}

interface Location {
  first_line?: unknown;
  first_column?: unknown;
  last_line?: unknown;
  last_column?: unknown;
}

const isLocation = (value: unknown): value is Location => typeof value === 'object' && value !== null;

/** What went wrong while reading a diagram's source. */
export function diagramError(error: unknown, source: string): RenderError {
  const message = error instanceof Error || (isLocation(error) && 'message' in error && typeof error.message === 'string') ? shortReport(String(error.message)) : 'diagram parse error';
  const hash = isLocation(error) && 'hash' in error && isLocation(error.hash) && 'loc' in error.hash ? error.hash.loc : null;
  if (!isLocation(hash) || typeof hash.first_line !== 'number' || typeof hash.first_column !== 'number') return { message, at: null };
  const position = placeOf(source, hash.first_line, hash.first_column);
  const end = typeof hash.last_line === 'number' && typeof hash.last_column === 'number' ? placeOf(source, hash.last_line, hash.last_column) : position;
  return { message, at: { position, length: Math.max(1, end - position) } };
}

/** The characters to mark as wrong: at least one, inside the text. */
export function markedRange({ position, length }: ErrorPlace, size: number): { from: number; to: number } {
  const from = Math.min(position, Math.max(0, size - 1));
  return { from, to: Math.max(from + 1, Math.min(position + length, size)) };
}
