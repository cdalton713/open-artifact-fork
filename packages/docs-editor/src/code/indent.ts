/** Tab, Shift-Tab and Enter in a code block: lines move by the step the code itself is indented with. */
import { type Command, type EditorState, TextSelection } from 'prosemirror-state';
import { schema } from '../editor/schema.ts';

export interface Edit {
  from: number;
  to: number;
  insert: string;
}

const BLANKS = /^[ \t]*/;
const LIST_LINE = /^\s*(?:[-*]|\d+[.)])\s+\S/;

/** What the first indented line starts with: a tab, or two spaces when it has just two; else four spaces. */
export function indentStep(code: string): string {
  const first = code.split('\n').find(line => /^[ \t]+\S/.test(line)) ?? '';
  if (first.startsWith('\t')) return '\t';
  return /^ {2}\S/.test(first) ? '  ' : '    ';
}

const lineStart = (code: string, at: number): number => (at === 0 ? 0 : code.lastIndexOf('\n', at - 1) + 1);

/** The changes that move the lines from `from` to `to` one step in or out, first to last. A blank line isn't moved in. */
export function moveLines(code: string, from: number, to: number, out: boolean): Edit[] {
  const step = indentStep(code);
  if (!out && from === to) return [{ from, to, insert: step }];
  const edits: Edit[] = [];
  // A selection that ends at the start of a line leaves that line alone.
  const last = lineStart(code, Math.max(from, to - 1));
  for (let start = lineStart(code, from); ; ) {
    if (out) {
      const lead = code.slice(start, start + step.length);
      const gone = lead.startsWith('\t') ? 1 : /^ */.exec(lead)![0].length;
      if (gone) edits.push({ from: start, to: start + gone, insert: '' });
    } else if (code[start] !== '\n') edits.push({ from: start, to: start, insert: step });
    if (start >= last) return edits;
    start = code.indexOf('\n', start) + 1;
  }
}

/**
 * Enter on an indented line: the new line starts as far in, and a line with nothing but its indent gives that up. Null
 * where the line isn't indented, and in a Markdown list, which goes on with its next item.
 */
export function newIndentedLine(code: string, from: number, to: number, markdown: boolean): Edit | null {
  const line = code.slice(lineStart(code, from), from);
  const lead = BLANKS.exec(line)![0];
  if (!lead || (markdown && LIST_LINE.test(line))) return null;
  const blank = from === to && lead === line && (code[to] ?? '\n') === '\n';
  return blank ? { from: from - lead.length, to, insert: '\n' } : { from, to, insert: `\n${lead}` };
}

/** The code the selection is in, unless some of it is only suggested. */
function codeAround({ selection, doc }: EditorState): { code: string; start: number; language: string | null } | null {
  const { $from, $to } = selection;
  if (!(selection instanceof TextSelection) || !$from.parent.type.spec.code || !$from.sameParent($to)) return null;
  if ([schema.marks.suggestIns!, schema.marks.suggestDel!].some(mark => doc.rangeHasMark($from.start(), $from.end(), mark))) return null;
  for (let depth = $from.depth; depth > 0; depth--) if ($from.node(depth).attrs.suggestId) return null;
  return { code: $from.parent.textContent, start: $from.start(), language: $from.parent.attrs.language as string | null };
}

const editing =
  (make: (at: { code: string; from: number; to: number; language: string | null }) => Edit[] | null): Command =>
  (state, dispatch, view) => {
    const around = view?.composing ? null : codeAround(state);
    if (!around) return false;
    const { from, to } = state.selection;
    const edits = make({ ...around, from: from - around.start, to: to - around.start });
    if (!edits) return false;
    if (dispatch && edits.length) {
      const { tr } = state;
      for (const edit of edits.toReversed()) {
        const [first, last] = [around.start + edit.from, around.start + edit.to];
        if (edit.insert) tr.insertText(edit.insert, first, last);
        else tr.delete(first, last);
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };

export const indentCode: Command = editing(({ code, from, to }) => moveLines(code, from, to, false));
export const outdentCode: Command = editing(({ code, from, to }) => moveLines(code, from, to, true));
export const enterInCode: Command = editing(({ code, from, to, language }) => {
  const edit = newIndentedLine(code, from, to, language === 'markdown');
  return edit && [edit];
});
