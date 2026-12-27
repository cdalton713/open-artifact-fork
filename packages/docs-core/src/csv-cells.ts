/** One cell of a CSV source: what it reads, and the stretch of the source it is written in, quotes and all. */
export interface CsvCell {
  text: string;
  from: number;
  to: number;
}

/** Anything but spaces and marks that show nothing, which may stand before the opening quote of a cell. */
const SEEN = /[^\s\p{Default_Ignorable_Code_Point}\p{Cf}]/u;

/** Reads a cell from `from` up to the comma, line break or end that closes it. */
function readCell(source: string, from: number): CsvCell {
  let text = '';
  let at = from;
  let quoted = false;
  let begun = false;
  while (at < source.length) {
    const char = String.fromCodePoint(source.codePointAt(at)!);
    if (quoted) {
      const doubled = char === '"' && source[at + 1] === '"';
      if (char !== '"' || doubled) text += char;
      else quoted = false;
      at += doubled ? 2 : char.length;
      continue;
    }
    if (char === ',' || char === '\n' || char === '\r') break;
    if (char === '"' && !begun) quoted = begun = true;
    else {
      text += char;
      begun ||= SEEN.test(char);
    }
    at += char.length;
  }
  return { text, from, to: at };
}

/** The rows of a CSV source. A break at the very end starts no row; a line with nothing on it is one empty cell. */
export function csvRows(source: string): CsvCell[][] {
  const rows: CsvCell[][] = [];
  let row: CsvCell[] = [];
  for (let from = 0; ; ) {
    const cell = readCell(source, from);
    row.push(cell);
    const end = source[cell.to];
    if (end === undefined) break;
    from = cell.to + (source.startsWith('\r\n', cell.to) ? 2 : 1);
    if (end !== ',') {
      rows.push(row);
      row = [];
    }
  }
  if (row.length > 1 || row[0]!.text) rows.push(row);
  return rows;
}
