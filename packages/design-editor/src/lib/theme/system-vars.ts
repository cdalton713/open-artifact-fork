/**
 * The design-system variables an artboard can write its colors and fonts
 * with: which installed systems' tokens reach it, and whether something on
 * the page could define them differently.
 */

import type { ColorRole, Look } from './look.ts';

/** A variable an installed system declares: a color, or a font stack. */
export interface SystemVar {
  value: string;
  /** The role the system gives the color. */
  role?: ColorRole;
}

export interface VarRef {
  /** The name without `--`, escapes undone. */
  name: string;
  start: number;
  end: number;
  fallback?: { start: number; end: number };
}

const HEAD = /var\(\s*--((?:[\w.-]|\\.)+)\s*/y;
const MAX_NESTING = 3;
const MAX_SEGMENTS = 8;
const MAX_TAGS = 64;

export const plainName = (name: string): string => name.replace(/\\(.)/g, '$1');

/** The `var()` that starts at `at`; a fallback may nest parentheses three deep. */
export function readVarRef(text: string, at: number): VarRef | undefined {
  HEAD.lastIndex = at;
  const head = HEAD.exec(text);
  if (!head) return undefined;
  const name = plainName(head[1]!);
  let i = HEAD.lastIndex;
  if (text[i] === ')') return { name, start: at, end: i + 1 };
  if (text[i] !== ',') return undefined;
  let from = i + 1;
  let depth = 0;
  for (i = from; i < text.length; i++) {
    if (text[i] === '(' && ++depth > MAX_NESTING) return undefined;
    if (text[i] !== ')') continue;
    if (depth > 0) {
      depth -= 1;
      continue;
    }
    let to = i;
    while (from < to && /\s/.test(text[from]!)) from++;
    while (to > from && /\s/.test(text[to - 1]!)) to--;
    return { name, start: at, end: i + 1, fallback: { start: from, end: to } };
  }
  return undefined;
}

/** Custom properties the file names anywhere but inside `var(`: the page may set those itself. */
export function namedByPage(source: string): Set<string> {
  const out = new Set<string>();
  for (const match of source.matchAll(/(var\(\s*)?(?<![\w-])--((?:[\w.-]|\\.)+)/g)) if (match[1] === undefined) out.add(plainName(match[2]!));
  return out;
}

const TAG = /<(link|script)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>`=]+))?)*)\s*\/?>/iy;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`=]+)))?/g;
const WEB_FONTS = String.raw`https:\/\/fonts\.(?:googleapis|gstatic)\.com\/css2?(?:\?[^"'\s()]*)?`;
const WEB_FONT_HREF = new RegExp(`^${WEB_FONTS}$`);
const WEB_FONT_IMPORT = new RegExp(String.raw`@import\s+(?:url\(\s*)?(["']?)${WEB_FONTS}\1\s*\)?\s*;`, 'g');
const TOKENS_HREF = /^(?:\.{1,2}\/)*ds\/([a-z0-9][a-z0-9_-]{0,63})\/tokens\.css$/;

/** What else can set a variable: other sheets, imported markup, script, and names built from pieces. */
const UNSEEN = [
  /@import\b|\.css\b|\bstylesheet/i,
  /<(?:base|dc-import|x-import)\b/i,
  /createElement\s*\(\s*["'`](?:script|link|style)\b/i,
  /\bsetProperty\s*\(\s*[^\s"']/,
  /\b(?:cssText|insertRule)\b/,
  /\bimport\s*\(|^\s*import\s+(?:[\w*{]|["'])/m,
  /--[\w-]*(?:\{\{|\$\{)/,
  /(["'`])--(?:[\w-]*-)?\1/,
];

/** The CSS of the file: its sheets and `style` attributes. */
function cssOf(source: string): string[] {
  return [
    ...[...source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map((m) => m[1]!),
    ...[...source.matchAll(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((m) => m[1] ?? m[2]!),
  ];
}

const count = (source: string, pattern: RegExp): number => source.match(pattern)?.length ?? 0;

/**
 * The folders of the systems whose `tokens.css` the artboard links, in link
 * order; undefined when something else on the page could set their variables.
 */
export function linkedSystems(source: string): string[] | undefined {
  const folders: string[] = [];
  const allowed: [number, number][] = [];
  let tags = 0;
  let runtime = 0;
  for (const match of source.matchAll(/<(?:link|script)\b/gi)) {
    if (++tags > MAX_TAGS) return undefined;
    TAG.lastIndex = match.index;
    const tag = TAG.exec(source);
    if (!tag) return undefined;
    const attrs = new Map<string, string>();
    for (const attr of tag[2]!.matchAll(ATTRIBUTE)) {
      const key = attr[1]!.toLowerCase();
      if (attrs.has(key)) return undefined;
      attrs.set(key, attr[2] ?? attr[3] ?? attr[4] ?? '');
    }
    if (tag[1]!.toLowerCase() === 'script') {
      const src = attrs.get('src');
      if (src === undefined) continue;
      if (!/^(?:\.\/)?support\.js$/.test(src) || attrs.size !== 1 || !/^<\/script\s*>/i.test(source.slice(TAG.lastIndex)) || ++runtime > 1) return undefined;
      continue;
    }
    if ([...attrs.keys()].some((key) => !['rel', 'href', 'crossorigin', 'type'].includes(key))) return undefined;
    const href = (attrs.get('href') ?? '').replace(/&amp;/g, '&');
    const folder = TOKENS_HREF.exec(href)?.[1];
    if (folder !== undefined) folders.push(folder);
    else if (!WEB_FONT_HREF.test(href)) return undefined;
    allowed.push([match.index, TAG.lastIndex]);
  }
  let rest = '';
  let at = 0;
  for (const [from, to] of allowed) {
    rest += source.slice(at, from);
    at = to;
  }
  rest = (rest + source.slice(at)).replace(WEB_FONT_IMPORT, '');
  if (UNSEEN.some((pattern) => pattern.test(rest))) return undefined;
  if (count(source, /<style\b/gi) !== count(source, /<\/style\b/gi) || count(source, /<script\b/gi) !== count(source, /<\/script\b/gi)) return undefined;
  if (/<svg\b(?:(?!<\/svg)[\s\S])*?<(?:style|script)\b/i.test(source)) return undefined;
  for (const css of cssOf(source)) {
    // An escape, an entity or a templated property name can spell a variable out of sight.
    if (/\\(?!\.)/.test(css) || /&(?!#39;|quot;|amp;)#?\w+;/.test(css) || /(?:^|[;{])\s*-?[\w-]*\{\{[^}]*\}\}[\w-]*\s*:/m.test(css)) return undefined;
  }
  for (const match of source.matchAll(/var\(\s*--((?:[\w.-]|\\.)+)/g)) if (plainName(match[1]!).split('.').length > MAX_SEGMENTS) return undefined;
  return folders;
}

/** The variables an artboard gets from the installed systems it links; a later sheet wins. */
export function systemVars(source: string, looks: readonly Look[]): Map<string, SystemVar> | undefined {
  const folders = linkedSystems(source);
  if (!folders?.length) return undefined;
  const themed = [...source.matchAll(/\sdata-theme\s*=\s*(["'])(.*?)\1/g)].map((m) => m[2]!);
  const vars = new Map<string, SystemVar>();
  for (const folder of folders) {
    const look = looks.find((each) => each.key === folder);
    // Under another of the system's themes the values differ from the ones read here.
    if (!look?.vars || themed.some((id) => id !== look.style.themes[0]?.id)) continue;
    for (const [name, value] of look.vars) vars.set(name, value);
  }
  for (const name of namedByPage(source)) vars.delete(name);
  return vars.size ? vars : undefined;
}
