import {
  attributeValue, elementChildren, hasTextHoles, isColumnTag, parseStyle, textContent,
  type HtmlElement, type TemplateModel,
} from '@openartifactsai/dc';
import { tableGrid, type TableGrid } from './table-edit.ts';

const children = (node: HtmlElement): HtmlElement[] => elementChildren(node).flatMap(item => [item, ...children(item)]);
const styles = (node: HtmlElement) => parseStyle(attributeValue(node, 'style') ?? '');
const sections = new Set(['thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'colgroup', 'col']);
const disallowed = new Set(['caption', 'del', 'mark', 'strike', 's', 'table', 'img', 'video', 'svg', 'input', 'script', 'style', 'sc-for', 'sc-if']);
const paint = ['background', 'color', 'text-decoration', 'shadow', 'border'];

function appearance(name: string): string {
  if (name === 'outline' || name.startsWith('outline-') || name === 'box-shadow') return 'shadow';
  if (name.startsWith('border') && name.endsWith('color')) return 'border';
  if (name.startsWith('text-decoration')) return 'text-decoration';
  return name.startsWith('background') ? 'background' : name;
}

/** Read the live sheet cascade once for each destination box. The clipboard has no rendered elements. */
function tableStyles(read: TableWriter['computed']): typeof styles {
  const cache = new Map<HtmlElement, ReturnType<typeof styles>>();
  return node => {
    const known = cache.get(node);
    if (known) return known;
    const rules = styles(node);
    cache.set(node, rules);
    const shown = read(node);
    if (!shown) return rules;
    const add = (property: string) => {
      const value = shown[property];
      if (!value || value === 'none' || value === 'transparent' || value === 'rgba(0, 0, 0, 0)') return;
      rules.push({ property, value, important: false });
    };
    if (shown.display === 'none') rules.push({ property: 'display', value: 'none', important: false });
    if (shown.position === 'absolute') add('position');
    for (const property of ['text-decoration', 'text-decoration-line', 'background-color', 'background-image', 'box-shadow']) add(property);
    if (attributeValue(node, 'class')) {
      add('color');
      add('font-weight');
    }
    for (const side of ['outline', 'border-left', 'border-top', 'border-right', 'border-bottom']) {
      if (parseFloat(shown[side + '-width']) > 0 && shown[side + '-style'] !== 'none') add(side + '-color');
    }
    return rules;
  };
}

function ink(box: HtmlElement, read: typeof styles) {
  const result = new Map<string, string[]>();
  for (const node of [box, ...children(box)]) {
    for (const { property, value } of read(node)) {
      const key = appearance(property);
      if (!result.has(key)) result.set(key, []);
      result.get(key)!.push(value);
    }
  }
  return result;
}

function complex(node: HtmlElement, fromClipboard: boolean, read: typeof styles): boolean {
  if (disallowed.has(node.tag) || (!fromClipboard && (node.tag === 'a' || node.tag === 'button'))) return true;
  if (node.attrs.some(({ name }) =>
    ['hidden', 'id', 'headers', 'title', 'aria-label', 'aria-labelledby'].includes(name) ||
    (node.tag === 'span' && name === 'class') || /^on[A-Za-z]/.test(name),
  )) return true;
  for (const { property, value } of read(node)) {
    if (value.includes('line-through') || (property === 'position' && value === 'absolute')) return true;
    if (property === 'display') {
      if (value === 'none') return true;
      if (fromClipboard && /grid|flex/.test(value) && node.children.filter(child => child.type !== 'text' || child.value.trim()).length > 1) return true;
    }
    if (!sections.has(node.tag) && (property.startsWith('background') || property === 'box-shadow' || property.startsWith('border'))) return true;
  }
  return false;
}

function simple(table: HtmlElement, input: boolean, read = styles): TableGrid['rows'] | null {
  const parts = children(table);
  const first = parts.find(part => part.tag === 'td' || part.tag === 'th');
  if (!first || parts.some(part => complex(part, input, read)) || hasTextHoles(table)) return null;
  const rows = tableGrid(first)?.rows;
  if (!rows?.length) return null;
  const body = rows.slice(1).map(row => row.cells.map(cell => ink(cell, read)));
  for (const key of paint) {
    const marks = body.map(row => row.map(cell => cell.get(key)?.join() ?? ''));
    const consistent = marks.every(row => row.every(value => value === row[0]));
    if (!consistent && (marks.length < 2 || marks.some(row => row.some((value, column) => value !== marks[0]![column])))) return null;
  }
  return rows;
}

/** For a larger grid, repeat an interior row or column only when its paint is unambiguous. */
function fits(groups: HtmlElement[][], goal: number, read: typeof styles): boolean {
  if (groups.length < 3 || groups.length >= goal) return true;
  const mark = (nodes: HtmlElement[]) => nodes.flatMap(node => {
    const values = ink(node, read);
    return [...paint, 'font-weight'].flatMap(key => values.get(key) ?? []);
  }).join();
  const middle = mark(groups.at(-2)!);
  return middle === mark(groups.at(-3)!) || (groups.length === 3 && mark(groups[2]!) === middle);
}

/** Map an output index back to the cell or row to restyle, retaining both ends whenever possible. */
export function gridSlot(index: number, count: number, goal: number): number {
  if (goal === 1 || index === 0) return 0;
  if (index === goal - 1 || count < 3) return count - 1;
  return Math.min(index, count - 2);
}

interface TableWriter {
  computed(node: HtmlElement): Record<string, string> | undefined;
  fill(target: HtmlElement, content: HtmlElement): string;
  clearWidth(cell: HtmlElement): string;
}

/** Text inside a cell may be one paragraph deep, with its own inline formatting. */
function label(cell: HtmlElement): HtmlElement | null {
  let focus = cell;
  for (;;) {
    const children = elementChildren(focus);
    const blocks = children.filter(node => ['div', 'p'].includes(node.tag));
    if (!blocks.length) return focus;
    if (blocks.length !== 1 || children.length !== 1 || focus.children.some(child => child.type === 'text' && child.value.trim())) return null;
    focus = blocks[0]!;
  }
}

export function replaceGrid(model: TemplateModel, table: HtmlElement, input: HtmlElement, writer: TableWriter): string | null {
  const read = tableStyles(writer.computed);
  const layout = simple(table, false, read);
  const values = simple(input, true);
  if (!layout || !values) return null;
  const footers = layout.filter(item => item.row.parent?.tag === 'tfoot').length;
  if (footers > 1 || layout.length < footers + 2 || values.length < footers + 2) return null;
  const width = values[0]!.cells.length;
  const columns = layout[0]!.cells.map((_, index) => layout.map(row => row.cells[index]!));
  const resize = columns.length !== width;
  if (resize && elementChildren(table).some(isColumnTag)) return null;
  if (!fits(columns, width, read) || !fits(layout.map(({ row }) => [row]), values.length, read)) return null;
  const source = model.text;
  const fragments = new Map<HtmlElement, string>();
  for (const [index, row] of values.entries()) {
    const base = layout[gridSlot(index, layout.length, values.length)]!;
    let line = source.slice(base.row.start, base.row.openEnd);
    for (const [column, value] of row.cells.entries()) {
      const cell = base.cells[gridSlot(column, columns.length, width)]!;
      const where = label(cell);
      const data = label(value);
      if (!where || !data || where.closeStart < 0) return null;
      const words = textContent(data).trim() ? writer.fill(where, data) : '';
      const prefix = resize ? writer.clearWidth(cell) : source.slice(cell.start, cell.openEnd);
      line += prefix + source.slice(cell.openEnd, where.openEnd);
      line += words ? words.slice(where.openEnd - where.start, words.lastIndexOf('</')) : '<br>';
      line += source.slice(where.closeStart, cell.end);
    }
    line += source.slice(base.row.closeStart, base.row.end);
    fragments.set(base.row, (fragments.get(base.row) ?? '') + line);
  }
  let html = '';
  let cursor = table.start;
  for (const { row } of layout) {
    html += source.slice(cursor, row.start) + (fragments.get(row) ?? '');
    cursor = row.end;
  }
  return html + source.slice(cursor, table.end);
}
