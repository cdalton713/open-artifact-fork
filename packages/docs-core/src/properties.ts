/**
 * What a doc says of itself beside its text: tags, a summary, where the original of a translation is. Each is a name
 * with a text or a list of texts, as the front matter of a Markdown file has them, and a send fills a form's fields with
 * those of the same name (`sendFieldFrom` in the protocol).
 *
 * A doc without them often says where its original is in its text: a line "Original: <a link>" at the top or the end.
 * {@link creditedSource} reads that one.
 */
import { isSendAddress } from '@openartifactsai/protocol/send';
import { type Block, isAtom } from './model.ts';

export type DocProperty = string | string[];
export type DocProperties = Record<string, DocProperty>;

export const PROPERTY_LIMITS = { count: 50, text: 2000, list: 50 } as const;
const PROPERTY_NAME = /^[\p{L}_][\p{L}\p{N}_ -]{0,63}$/u;

export const isPropertyName = (name: string): boolean => PROPERTY_NAME.test(name) && name.trim() === name;

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= PROPERTY_LIMITS.text;
export const isPropertyValue = (value: unknown): value is DocProperty => isText(value) || (Array.isArray(value) && value.length > 0 && value.length <= PROPERTY_LIMITS.list && value.every(isText));

/** Whether a whole record can be kept. */
export const arePropertiesOf = (value: Record<string, unknown>): value is DocProperties =>
  Object.keys(value).length <= PROPERTY_LIMITS.count && Object.entries(value).every(([name, one]) => isPropertyName(name) && isPropertyValue(one));

// ---- front matter ---------------------------------------------------------------------------------------------------

/** A value on one line, without its quotation marks or the comment after it. */
function scalarOf(text: string): string {
  const quoted = /^"((?:[^"\\]|\\.)*)"|^'((?:[^']|'')*)'/.exec(text);
  if (quoted) return quoted[1] !== undefined ? quoted[1].replace(/\\(["\\])/g, '$1') : quoted[2]!.replaceAll("''", "'");
  return text.replace(/(?:^|\s)#.*$/, '').trim();
}

const listOf = (text: string): string[] => (text.match(/\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,]+)/g) ?? []).map((one) => scalarOf(one.trim())).filter(Boolean);

/**
 * The properties in a Markdown file's front matter: `name: value`, `name: [a, b]`, `name:` over a list, a folded text or
 * one level of names (`source:` over `url:` is `source-url`). What is written in other ways is left out, and so is the
 * title, which names the doc.
 */
export function frontMatterProperties(yaml: string): DocProperties {
  const out: DocProperties = {};
  const put = (name: string, value: string | string[]): void => {
    if (name.toLowerCase() !== 'title' && isPropertyName(name) && isPropertyValue(value) && Object.keys(out).length < PROPERTY_LIMITS.count) out[name] = value;
  };
  const lines = yaml.split('\n');
  for (let at = 0; at < lines.length; at++) {
    const [, name, rest] = /^([^\s#:][^:]*?)\s*:(?:\s+(.*))?$/.exec(lines[at]!.trimEnd()) ?? [];
    if (!name) continue;
    const value = (rest ?? '').trim();
    const under: string[] = [];
    while (at + 1 < lines.length && /^(?:\s+\S|- |\s*$)/.test(lines[at + 1]!)) under.push(lines[++at]!.trim());
    const said = under.filter(Boolean);
    const list = /^\[(.*)\]\s*(?:#.*)?$/.exec(value);
    if (list) put(name, listOf(list[1]!));
    else if (/^[|>][+-]?$/.test(value)) put(name, said.join(value[0] === '|' ? '\n' : ' '));
    else if (value && !/^[{&*!]/.test(value)) put(name, scalarOf(value));
    else if (!value && said.length && said.every((line) => line.startsWith('- '))) put(name, said.map((line) => scalarOf(line.slice(2).trim())).filter(Boolean));
    else if (!value) {
      for (const line of said) {
        const [, inner, text] = /^([\w-]+)\s*:\s+(.+)$/.exec(line) ?? [];
        if (inner && !/^[[{&*!|>]/.test(text!)) put(`${name}-${inner}`, scalarOf(text!));
      }
    }
  }
  return out;
}

// ---- the original, as the text gives it -----------------------------------------------------------------------------

/** "Original:" at the start of a line or after a mark between parts, in the languages the pages speak. */
const LABEL = /(?:^|[\n·•|｜,，;；])\s*(?:原文(?:链接|連結|鏈接|地址|網址|网址)?|원문(?: ?링크)?|original(?: article| post| link)?|(?:artigo|texto|post) original)\s*[:：]\s*/giu;
const BETWEEN_PARTS = /[\n·•|｜]/;
/** How many of the first and of the last paragraphs may hold the line. */
const OPENING = 8;
const CLOSING = 3;

/** A paragraph's characters, each with the address it links to. A chip is one that ends no part. */
const lineOf = (block: Block): { ch: string; link?: string }[] =>
  (block.inline ?? []).flatMap((item) => {
    if (isAtom(item)) return [{ ch: item.atom === 'hardBreak' ? '\n' : '￼' }];
    const link = item.marks?.link;
    return [...item.ch].map((ch) => (typeof link === 'string' ? { ch, link } : { ch }));
  });

function creditIn(block: Block): DocProperties | null {
  const line = lineOf(block);
  // One character for each entry, so that a place in the text is one in the line.
  const text = line.map(({ ch }) => (ch.length === 1 ? ch : '￼')).join('');
  for (const label of text.matchAll(LABEL)) {
    const from = label.index + label[0].length;
    let at = from;
    while (at < line.length && line[at]!.link === undefined && !BETWEEN_PARTS.test(line[at]!.ch)) at++;
    const words = (start: number, end: number): string => line.slice(start, end).map(({ ch }) => ch).join('').replaceAll('￼', '').replace(/\s+/g, ' ').trim();
    const before = words(from, at);
    const url = line[at]?.link;
    if (url === undefined) {
      const bare = /https?:\/\/[^\s<>"'（）「」《》，。；]+/i.exec(before)?.[0];
      if (bare && isSendAddress(bare)) return { 'source-url': bare };
      continue;
    }
    if (!isSendAddress(url)) continue;
    let end = at;
    while (end < line.length && line[end]!.link === url) end++;
    // The title is the link, or stands before it: "Original: A title (link)".
    const title = before.replace(/^[\s《「“"'(（[【]+|[\s》」”"'(（[【:：,，-]+$/gu, '') || words(at, end);
    return { 'source-url': url, ...(isText(title) && !/^https?:\/\//i.test(title) ? { 'source-title': title } : {}) };
  }
  return null;
}

/** Where a tab says its original is, as `source-url` and `source-title`; null when it does not say it with a link. */
export function creditedSource(blocks: readonly Block[]): DocProperties | null {
  const lines: Block[] = [];
  const visit = (list: readonly Block[]): void => {
    for (const block of list) {
      if (block.type === 'paragraph' && block.inline?.length) lines.push(block);
      else if (block.type === 'blockquote' || block.type === 'list' || block.type === 'listItem') visit(block.children ?? []);
    }
  };
  visit(blocks);
  for (const line of [...lines.slice(0, OPENING), ...lines.slice(OPENING).slice(-CLOSING)]) {
    const credit = creditIn(line);
    if (credit) return credit;
  }
  return null;
}

/** What a send takes from a doc: its own properties, lists as one line, and the original its text names when they name none. */
export function sentProperties(own: DocProperties | undefined, blocks: readonly Block[]): Record<string, string> {
  const said = Object.fromEntries(Object.entries(own ?? {}).map(([name, value]) => [name, Array.isArray(value) ? value.join(', ') : value]));
  const named = Object.keys(said).some((name) => /^(?:source|original)[\s_-]?(?:url|title)$/i.test(name));
  return { ...(named ? {} : (creditedSource(blocks) as Record<string, string> | null)), ...said };
}
