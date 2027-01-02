/** A pipe table for the clipboard, from the editor's current cells, including any unsaved changes. */
import { Fragment, type Node as PMNode, Slice } from 'prosemirror-model';
import { TableMap } from 'prosemirror-tables';
import { isFormulaMark, isTable } from '../editor/schema.ts';
import { isAllowedHref } from '../selbar/link-url.ts';
import { standingCopy } from '../suggest/copy.ts';

type Label = (node: PMNode) => string;

const literal = (words: string) => words.replace(/[\\|*`_~!<>[\]]|&(?=#?\w+;)/g, '\\$&');
const address = (url: string) => url.replace(/[\\|<>\s]/g, encodeURIComponent).replaceAll('(', '%28').replaceAll(')', '%29');

function code(words: string): string {
  // The table reader removes one backslash before a pipe. Inside backticks the other slashes stay literal.
  if (words.includes('\\|')) return `<code>${literal(words)}</code>`;
  const longest = (words.match(/`+/g) ?? []).reduce((n, run) => Math.max(n, run.length), 0);
  const ticks = '`'.repeat(longest + 1);
  const padding = words.startsWith('`') || words.endsWith('`') || (words.startsWith(' ') && words.endsWith(' ') && words.trim());
  const content = words.replaceAll('|', '\\|');
  return ticks + (padding ? ` ${content} ` : content) + ticks;
}

const delimiters: Record<string, string> = { bold: '**', italic: '*', strike: '~~' };
const keep = new Set([...Object.keys(delimiters), 'code', 'link', 'underline']);

function inline(node: PMNode, label: Label): string {
  if (node.type.name === 'hardBreak') return '<br>';
  if (node.type.name === 'footnote') return `[^${node.attrs.footnote}]`;
  const text = node.text ?? label(node);
  const asCode = node.marks.some(mark => mark.type.name === 'code');
  const middle = asCode ? text : text.trim();
  if (!middle) return text;
  let content = node.marks.some(isFormulaMark) ? `$${middle.replaceAll('|', '\\|')}$` : asCode ? code(middle) : literal(middle);
  if (node.type.name === 'media') {
    const src = node.attrs.blob ?? node.attrs.src ?? node.attrs.url;
    if (typeof src === 'string' && (isAllowedHref(src) || /^blob\/[\w-]+$/.test(src))) content = `![${content}](${address(src)})`;
  }
  if (node.marks.some(mark => mark.type.name === 'underline')) content = `<u>${content}</u>`;
  for (const mark of node.marks.toReversed()) {
    const token = delimiters[mark.type.name];
    if (token) content = token + content + token;
  }
  const href = node.marks.find(mark => mark.type.name === 'link')?.attrs.href;
  if (isAllowedHref(href)) content = `[${content}](${address(href)})`;
  return text.replace(middle, () => content);
}

function lines(block: PMNode, label: Label): string {
  if (block.inlineContent) {
    // Ignore changes in typeface or color before emitting delimiters for adjacent words.
    const runs = Fragment.from(block.content.content.map(node => node.mark(node.marks.filter(mark => keep.has(mark.type.name)))));
    return runs.content.map(run => inline(run, label)).join('');
  }
  return block.content.content.map((child, index) => {
    const body = lines(child, label);
    if (block.type.name !== 'list') return body;
    if (block.attrs.kind === 'ordered') return `${Number(block.attrs.start ?? 1) + index}. ${body}`;
    if (block.attrs.kind === 'check') return `- [${child.attrs.checked ? 'x' : ' '}] ${body}`;
    return '- ' + body;
  }).join('<br>');
}

/** The first row supplies the headings. A merged cell occupies several slots but contributes its words only once. */
export function tableMarkdown(node: PMNode, label: Label): string | null {
  const copy = standingCopy(new Slice(Fragment.from(node), 0, 0));
  const table = copy.slice.content.firstChild;
  if (!table || !isTable(table) || (copy.leftOut && !copy.held)) return null;
  const { width, map } = TableMap.get(table);
  const seen = new Set<number>();
  const divider = Array<string>(width).fill('---');
  const rows = table.content.content.map((row, index) => {
    let child = 0;
    return map.slice(index * width, (index + 1) * width).map((offset, col) => {
      if (!offset || seen.has(offset)) return '';
      seen.add(offset);
      const cell = row.child(child++);
      const { align, colspan } = cell.attrs;
      if (!index && (align === 'center' || align === 'right')) divider.fill(align === 'center' ? ':---:' : '---:', col, col + colspan);
      return lines(cell, label).trim().replace(/\r\n?|\n/g, '<br>');
    });
  });
  rows.splice(1, 0, divider);
  return rows.map(row => `| ${row.join(' | ')} |`).join('\n');
}
