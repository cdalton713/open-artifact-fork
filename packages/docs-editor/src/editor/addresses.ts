/** Reading addresses out of the text: the one a typed word means, and the one the selected words are. */
import type { Node as PMNode } from 'prosemirror-model';
import { type EditorState, TextSelection } from 'prosemirror-state';
import { isSuggestionMark, schema } from './schema.ts';

export interface Address {
  /** Where the address starts in the words it was read from. */
  at: number;
  text: string;
  href: string;
}

/** The longest text read as one address. */
export const ADDRESS_MAX = 8192;

const MAILBOX = /^[\w.+-]{1,64}$/;
const MAIL_HOST = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i;
/** `logo@2x.png` and `pkg@1.2.beta` are a file and a package. */
const VERSION = /^(?:\d+x\.|\d+\.\d)/i;
const SCHEME = /^https?:\/\//i;
const HOST_LABEL = /^[a-z0-9-]+$/i;
/** The endings a host with no scheme and no `www.` needs, besides a path: `notes.md/x` is a file. */
const USUAL_ENDINGS = new Set('com org net edu gov io ai dev app co me info uk de fr ca au in jp br nl eu'.split(' '));

const count = (text: string, letter: string) => text.split(letter).length - 1;

/** The words without the brackets, quotes and stops around them; a `)` that closes one of their own stays. */
function withoutPunctuation(words: string): { at: number; text: string } {
  const opened = words.replace(/^[([{<"'\u201c\u2018]+/, '');
  let text = opened;
  while (/[.,;:!?)\]}>"'\u201d\u2019]$/.test(text) && !(text.endsWith(')') && count(text, ')') <= count(text, '('))) text = text.slice(0, -1);
  return { at: words.length - opened.length, text };
}

function isMail(text: string): boolean {
  const [mailbox = '', host = '', ...more] = text.split('@');
  return !more.length && MAILBOX.test(mailbox) && MAIL_HOST.test(host) && !VERSION.test(host);
}

function isHostWithPath(text: string): boolean {
  const slash = text.indexOf('/');
  const labels = text.slice(0, slash).split('.');
  return slash > 0 && slash < text.length - 1 && labels.length > 1 && USUAL_ENDINGS.has(labels.at(-1)!) && labels.every(label => HOST_LABEL.test(label));
}

function startsWithWww(text: string): boolean {
  const [www, site = '', ending = ''] = text.split('.');
  return www?.toLowerCase() === 'www' && HOST_LABEL.test(site) && /^[a-z0-9]/i.test(ending);
}

/** The address one typed word is, or null. */
export function typedAddress(word: string): Address | null {
  const { at, text } = withoutPunctuation(word);
  if (isMail(text)) return { at, text, href: `mailto:${text}` };
  const scheme = SCHEME.exec(text)?.[0];
  if (scheme && scheme !== text) return { at, text, href: text };
  return startsWithWww(text) || isHostWithPath(text) ? { at, text, href: `https://${text}` } : null;
}

/** A `go/…` word: the short name some offices give a page. It says where it goes, so it is never swapped as an address. */
export const isGoWord = (words: string): boolean => words.slice(0, 3).toLowerCase() === 'go/';

const OPENS: Record<string, string> = { ']': '[', '}': '{' };

/** The web address one word is, with the `]` and `}` after it that close brackets of its own. */
export function webAddress(word: string): Address | null {
  const typed = typedAddress(word);
  if (!typed || typed.href.startsWith('mailto:') || isGoWord(typed.text)) return null;
  let { text } = typed;
  for (const sign of word.slice(typed.at + text.length)) {
    const opening = OPENS[sign];
    if (!opening || count(text, opening) <= count(text, sign)) break;
    text += sign;
  }
  return { at: typed.at, text, href: typed.href + text.slice(typed.text.length) };
}

/** An address as people write it: no scheme, no slash at the end, the host in small letters. */
function spoken(address: string): string {
  const bare = address.replace(/^https?:\/\//i, '').replace(/\/$/, '');
  const host = bare.split(/[/?#]/, 1)[0]!;
  return host.toLowerCase() + bare.slice(host.length);
}

/** Whether `words` are how `href` itself is written, `www.` or not. */
export const saysAddress = (words: string, href: string): boolean => [spoken(words), `www.${spoken(words)}`].includes(spoken(href));

/** Whether `words` are how `href` is written, or a part of that with a dot in it. */
export const saysPartOf = (words: string, href: string): boolean => saysAddress(words, href) || (words.includes('.') && spoken(href).includes(spoken(words)));

const hrefOf = (node: PMNode | null | undefined): string | undefined => node?.marks.find(mark => mark.type === schema.marks.link)?.attrs.href;

/** The text of a block's nodes that carry the link `href` (none: undefined), blanks for the rest, letter for position. */
function lettersLinked(block: PMNode, href: string | undefined): string {
  return block.content.content.map(node => {
    const counts = node.isText && hrefOf(node) === href && !node.marks.some(mark => mark.type.name === 'suggestDel');
    return counts ? node.text! : ' '.repeat(node.nodeSize);
  }).join('');
}

const brokenAt = (leaf: PMNode) => (leaf.type.name === 'hardBreak' ? '\n' : '\ufffc');

/** The words of a selection or a slice, blocks and line breaks as `\n`, other objects as one sign each. */
export const wordsOf = (content: PMNode['content'], from = 0, to = content.size): string => content.textBetween(from, to, '\n', brokenAt);

/**
 * The selected words when they are one whole web address (spaces around it aside), and where it is: not a part of a
 * longer one, not words that stand for one ("look here"), not in a code block.
 */
export function selectedAddress({ doc, selection }: EditorState): { from: number; to: number; words: string } | null {
  if (!(selection instanceof TextSelection) || selection.empty || selection.to - selection.from > ADDRESS_MAX) return null;
  const words = wordsOf(doc.content, selection.from, selection.to).trim();
  if (!words || /[\s\ufffc]/.test(words)) return null;
  let start = -1;
  doc.nodesBetween(selection.from, selection.to, (node, pos) => {
    if (start >= 0 || !node.isText) return start < 0;
    const from = Math.max(selection.from, pos);
    const lead = node.text!.slice(from - pos).search(/\S/);
    if (lead >= 0) start = from + lead;
    return false;
  });
  const end = start + words.length;
  const $start = doc.resolve(start);
  if ($start.parent.type.spec.code) return null;
  const linked = (from: number, to: number) => from < to && doc.rangeHasMark(from, to, schema.marks.link!);
  if (linked(selection.from, start) || linked(end, selection.to)) return null;

  const href = hrefOf($start.nodeAfter);
  const line = lettersLinked($start.parent, href);
  const before = /\S*$/.exec(line.slice(0, $start.parentOffset))![0];
  const after = /^\S*/.exec(line.slice($start.parentOffset + words.length))![0];
  if (href !== undefined && !before && !after && !isGoWord(words) && saysAddress(words, href)) return { from: start, to: end, words };

  const own = webAddress(words);
  if (!own) return null;
  // A scheme in the selection starts an address of its own, unless one is open already.
  const lead = /^https?:/i.test(own.text) && !before.includes('://') ? '' : before;
  const whole = webAddress(lead + words + /^[\x21-\x7e\p{L}\p{N}\p{M}]*/u.exec(after)![0]);
  if (whole?.text !== own.text || whole.at !== lead.length + own.at) return null;
  // Stops and brackets that are part of the link go with it.
  let [from, to] = [own.at, own.at + own.text.length];
  while (from > 0 && linked(start + from - 1, start + from)) from--;
  while (to < words.length && linked(start + to, start + to + 1)) to++;
  return { from: start + from, to: start + to, words: words.slice(from, to) };
}

/** Whether a suggestion added some of the words from `from` to `to` and not the rest, or several did. */
export function mixesAddedWords(doc: PMNode, from: number, to: number): boolean {
  const added = new Set<unknown>();
  doc.nodesBetween(from, to, node => {
    if (node.isInline) added.add(node.marks.find(mark => mark.type.name === 'suggestIns')?.attrs.suggestId);
    return !node.isInline;
  });
  return added.size > 1;
}

export const holdsSuggestion = (doc: PMNode, from: number, to: number): boolean => {
  let found = false;
  doc.nodesBetween(from, to, node => {
    found ||= node.marks.some(isSuggestionMark);
  });
  return found;
};
