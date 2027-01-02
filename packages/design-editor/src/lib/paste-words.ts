import { attributeValue, decodeEntities, elementSource, escapeAttribute, escapeText, parseHtml, parseTemplate } from '@openartifactsai/dc';
import { sanitizeHtml } from './sanitize.ts';

/** Decode additional named entities in a detached document containing one reference only. */
export function clipboardEntities(source: string): string {
  if (!source.includes('&')) return source;
  const decoder = typeof DOMParser === 'undefined' ? null : new DOMParser();
  const known = new Map<string, string>();
  return source.replace(/&[a-z][a-z0-9]*;/gi, name => {
    if (known.has(name)) return known.get(name)!;
    const text = decodeEntities(name);
    if (text !== name || !decoder) return name;
    const decoded = decoder.parseFromString(name, 'text/html').body.textContent;
    const safe = decoded && decoded !== name ? escapeText(decoded) : name;
    known.set(name, safe);
    return safe;
  });
}

const pictureSuffixes = new Set('jpg jpeg jfif pjpg pjpeg pjp bmp gif png webp avif apng svg ico heic heif jxl tif tiff mp4 m4v webm mov'.split(' '));

/** A description supplied with the picture. File names and invisible labels are not descriptions. */
export function pictureDescription(value: string): string | undefined {
  const words = value.slice(0, 4000).trim().split(/\s+/).join(' ');
  const text = Array.from(words).slice(0, 250).join('');
  if (!/[^\p{C}\p{Default_Ignorable_Code_Point}\s\u2800]/u.test(text) || /[\p{Cs}{}<\x00-\x1f\x7f]|data-dc-script/iu.test(text)) return;
  const dot = text.lastIndexOf('.');
  if (dot > 0 && pictureSuffixes.has(text.slice(dot + 1).toLowerCase())) {
    const stem = text.slice(0, dot);
    if (!stem.includes(' ') || /^image \(\d+\)$/i.test(stem) || /^screen\s?shot .{1,80}$/i.test(stem)) return;
  }
  return text;
}

/** Ignore clipboard envelope tags. Only a sole picture can describe the accompanying file. */
export function clipboardPictureDescription(html: string, text: string): string | undefined {
  if (!html || (text.trim() && html.includes('data-open-artifacts-design'))) return;
  const nodes = parseHtml(html.replace(/\0$/, '')).reverse();
  let description: string | undefined;
  let wrappers = 0;
  let seen = false;
  while (nodes.length) {
    const node = nodes.pop()!;
    if (node.type === 'text') {
      if (node.value.trim()) return;
    } else if (node.type === 'comment') {
      if (node.raw.toLowerCase() !== (seen ? '<!--endfragment-->' : '<!--startfragment-->')) return;
    } else {
      if (seen || node.attrs.length > 64 || node.attrs.some(attr => !/["']/.test(html[attr.end - 1] ?? ''))) return;
      if (node.tag === 'img') {
        seen = true;
        description = pictureDescription(attributeValue(node, 'alt') ?? '');
      } else {
        if (!['html', 'head', 'meta', 'body'].includes(node.tag) || ++wrappers > 12) return;
        for (let i = node.children.length - 1; i >= 0; i--) nodes.push(node.children[i]!);
      }
    }
  }
  return description;
}

const escape = (text: string) => escapeText(text).replaceAll('{{', '{<wbr>{');
const escaped = new Set(['*', '[', ']', '\\', '`', '|', '(', ')']);

/** Backtick fences close only on a run of the same length. */
function codeEnd(text: string, at: number): { start: number; end: number; next: number } | null {
  let start = at + 1;
  while (text[start] === '`') start++;
  let end = text.indexOf('`', start);
  while (end !== -1) {
    let next = end + 1;
    while (text[next] === '`') next++;
    if (next - end === start - at) return { start, end, next };
    end = text.indexOf('`', next);
  }
  return null;
}

/** A link's outer parentheses surround a URL which can have parentheses of its own. */
function linkAt(text: string, start: number): { next: number; html: string } | null {
  // An intervening opener starts a different label.
  let label = start + 1;
  while (label < text.length && text[label] !== ']') {
    if (text[label] === '[') return null;
    label++;
  }
  if (text[label + 1] !== '(') return null;
  if (label <= start + 1 || !/^https?:\/\//i.test(text.slice(label + 2, label + 10))) return null;
  let nested = 0;
  let address = '';
  for (let i = label + 2; i < text.length; i++) {
    const char = text[i]!;
    if (/[\s<>]/.test(char)) return null;
    if (char === ')' && nested === 0) {
      if (!URL.canParse(address) || address.includes('{{')) return null;
      const words = escape(text.slice(start + 1, label));
      return { next: i + 1, html: `<a href="${escapeAttribute(address)}">${words}</a>` };
    }
    if (char === '(') nested++;
    if (char === ')') nested--;
    address += char === '(' ? '%28' : char === ')' ? '%29' : char;
  }
  return null;
}

const open = ['', '<em>', '<strong>', '<strong><em>'];
const close = ['', '</em>', '</strong>', '</em></strong>'];

/** Parse one line without letting escaped text and code take part in emphasis or table separators. */
export function clipboardLine(text: string, cell = false): string {
  const pieces: string[] = [];
  const marks: { at: number; size: number }[] = [];
  const path = /^(?:[a-z]:\\|\\\\|\/)(?:\S.*)?$/i.test(text);
  let at = 0;
  let run = 0;
  const push = (html: string, next: number): void => {
    if (at > run) pieces.push(escape(text.slice(run, at)));
    pieces.push(html);
    run = at = next;
  };
  while (at < text.length) {
    const char = text[at]!;
    if (char === '\\' && escaped.has(text[at + 1]!) && !path) {
      push(text[at + 1]!, at + 2);
      continue;
    }
    if (char === '`') {
      const code = codeEnd(text, at);
      if (code) {
        push(`<code>${escape(text.slice(code.start, code.end))}</code>`, code.next);
        continue;
      }
      while (text[at] === '`') at++;
      continue;
    }
    if (char === '[') {
      const link = linkAt(text, at);
      if (link) {
        push(link.html, link.next);
        continue;
      }
    }
    if (char === '*' && !path) {
      let next = at + 1;
      while (text[next] === '*') next++;
      const size = next - at;
      const previous = marks.at(-1);
      if (previous?.size === size && !/\s/.test(text[at - 1]!)) {
        marks.pop();
        pieces[previous.at] = open[size]!;
        push(close[size]!, next);
      } else if (size <= 3 && next < text.length && !/\s/.test(text[next]!)) {
        push('*'.repeat(size), next);
        marks.push({ at: pieces.length - 1, size });
      } else at = next;
      continue;
    }
    if (cell && char === '<') {
      const tag = /^<(br\s*\/?|\/?sup)>/i.exec(text.slice(at, at + 10));
      if (tag) {
        push(tag[1]!.toLowerCase().startsWith('br') ? '<br>' : tag[0].toLowerCase(), at + tag[0].length);
        continue;
      }
    }
    at++;
  }
  return pieces.join('') + escape(text.slice(run));
}

/** Split pipe-delimited cells, skipping escapes and fenced runs. */
export function pipeCells(line: string): string[] {
  const text = line.trim();
  let from = text.startsWith('|') ? 1 : 0;
  const parts: string[] = [];
  for (let index = from; index < text.length; index++) {
    if (text[index] === '\\') index++;
    else if (text[index] === '`') {
      const code = codeEnd(text, index);
      if (code) index = code.next - 1;
      else while (text[index + 1] === '`') index++;
    } else if (text[index] === '|') {
      parts.push(text.slice(from, index).trim());
      from = index + 1;
    }
  }
  if (from < text.length) parts.push(text.slice(from).trim());
  return parts;
}

function table(lines: string[], minimum: number): string | null {
  const pipes = lines[1]?.includes('|') && pipeCells(lines[1]).every(cell => /^:?-+:?$/.test(cell));
  if (!pipes && !lines[0]?.includes('\t')) return null;
  const rows = pipes ? lines.filter((_, index) => index !== 1).map(pipeCells) : lines.map(line => line.split('\t'));
  const width = rows[0]?.length ?? 0;
  if (rows.length < minimum || width < minimum || rows.some(row => row.length !== width)) return null;
  const contents = rows.map((row, index) => {
    const tag = pipes && index === 0 ? 'th' : 'td';
    return '<tr>' + row.map(words => `<${tag}>${clipboardLine(words, true)}</${tag}>`).join('') + '</tr>';
  });
  return '<table><tbody>' + contents.join('') + '</tbody></table>';
}

/** Prefer structured cells over a plain clipboard flavor with embedded newlines. */
export function pastedTable(html: string, minimum = 2): string | null {
  if (!/<table[\s>]/i.test(html)) return null;
  const model = parseTemplate(sanitizeHtml(clipboardEntities(html)));
  const tables = model.elements.filter(item => item.tag === 'table');
  if (tables.length !== 1) return null;
  const rows = model.elements.filter(item => item.tag === 'tr');
  if (rows.length < minimum) return null;
  const widths = rows.map(row => row.children.reduce((count, item) =>
    count + Number(item.type === 'element' && (item.tag === 'th' || item.tag === 'td')), 0));
  if (!widths.some(width => width >= minimum)) return null;
  return elementSource(model, tables[0]!);
}

/** Keep the plain-text paste path when the text has no formatting to preserve. */
export function clipboardMarkup(text: string, minimum = 2): string | null {
  const source = text.trim().replace(/\r\n?/g, '\n');
  if (!source || source.length > 200_000) return null;
  const grid = table(source.split('\n'), minimum);
  if (grid) return grid;
  if (!/[\[`*]/.test(source)) return null;
  const paragraphs = source.split(/\n{2,}/).map(block => block.split('\n').map(line => clipboardLine(line)).join('<br>'));
  return paragraphs.map(words => `<p style="margin: 0">${words}</p>`).join('\n');
}
