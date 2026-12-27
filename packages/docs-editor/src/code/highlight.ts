/**
 * Syntax highlighting with highlight.js, loaded on first use with each grammar fetched when a block needs it. The
 * result is a list of classed ranges over the block's text, which the plugin turns into decorations.
 */
import type { HLJSApi, LanguageFn } from 'highlight.js';
import { DETECTED, detectLanguage } from './detect-language.ts';

export interface TokenRange {
  from: number;
  to: number;
  /** Space-separated token classes, e.g. `hljs-string`. */
  classes: string;
}

export interface Highlighted {
  ranges: TokenRange[];
  /** The grammar auto-detection chose (null when the block names its language, or nothing fit). */
  detected: string | null;
}

type GrammarModule = { default: LanguageFn };

/** A name after a dot is an attribute, whatever it is called: `self.class`, `np.or`. */
async function python(): Promise<GrammarModule> {
  const { default: grammar } = await import('highlight.js/lib/languages/python');
  const dot = String.raw`\.(?:\\\r?\n[ \t]*)?`;
  const name = String.raw`[\p{XID_Start}_]\p{XID_Continue}*`;
  return {
    default: hljs => {
      const language = grammar(hljs);
      Object.assign(language.keywords as Record<string, unknown>, { $pattern: `${dot}(?!import\\b)${name}|${name}` });
      language.contains.unshift({ match: `${dot}(?:class|def|or|self)\\b` });
      return language;
    },
  };
}

const typescript = () => import('highlight.js/lib/languages/typescript');
const xml = () => import('highlight.js/lib/languages/xml');

const LOADERS: Readonly<Record<string, () => Promise<GrammarModule>>> = {
  bash: () => import('highlight.js/lib/languages/bash'),
  css: () => import('highlight.js/lib/languages/css'),
  html: xml,
  // JavaScript is highlighted with the types it may have.
  javascript: typescript,
  json: () => import('highlight.js/lib/languages/json'),
  latex: () => import('highlight.js/lib/languages/latex'),
  lean: () => import('./lean-grammar.ts'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  python,
  sql: () => import('highlight.js/lib/languages/sql'),
  typescript,
  xml,
  yaml: () => import('highlight.js/lib/languages/yaml'),
};

/** Languages written inside others: scripts and styles in a page, markup in a script or a note. */
const HOLDS: Readonly<Record<string, readonly string[]>> = {
  html: ['css', 'javascript'],
  javascript: ['css', 'xml'],
  markdown: ['css', 'javascript', 'xml'],
  typescript: ['css', 'javascript', 'xml'],
  xml: ['css', 'javascript'],
};
const needed = (grammar: string): string[] => [grammar, ...(HOLDS[grammar] ?? [])];

let core: HLJSApi | null = null;
/** Ranks the languages for {@link detectLanguage}: it knows only those, each as the highlighter has it. */
let detector: HLJSApi | null = null;
let detectorLoading: Promise<boolean> | null = null;
let coreLoading: Promise<HLJSApi> | null = null;
const loaded = new Set<string>();
const loading = new Map<string, Promise<boolean>>();

function loadCore(): Promise<HLJSApi> {
  coreLoading ??= import('highlight.js/lib/core').then(module => {
    core = module.default;
    return core;
  });
  return coreLoading;
}

/** Whether the grammars `grammar` needs are loaded (all of auto-detection's for `auto`). */
export function grammarReady(grammar: string): boolean {
  if (!core) return false;
  return grammar === 'auto' ? detector !== null : needed(grammar).every(name => loaded.has(name));
}

function loadDetector(): Promise<boolean> {
  detectorLoading ??= Promise.all([
    loadCore(),
    import('highlight.js/lib/languages/python'),
    ...DETECTED.map(async name => ({ name, painted: await loadGrammar(name), module: await LOADERS[name]!() })),
  ])
    .then(([hljs, plainPython, ...grammars]) => {
      if (!grammars.every(each => each.painted)) return false;
      const ranks = hljs.newInstance();
      for (const { name, module } of grammars) ranks.registerLanguage(name, name === 'python' ? plainPython.default : module.default);
      detector = ranks;
      return true;
    })
    .catch(() => false);
  return detectorLoading;
}

function loadOne(grammar: string): Promise<boolean> {
  const loader = LOADERS[grammar];
  if (!loader) return Promise.resolve(false);
  let pending = loading.get(grammar);
  if (!pending) {
    pending = Promise.all([loadCore(), loader()])
      .then(([hljs, module]) => {
        hljs.registerLanguage(grammar, module.default);
        loaded.add(grammar);
        return true;
      })
      .catch(() => false);
    loading.set(grammar, pending);
  }
  return pending;
}

/** Loads a grammar with those it needs (or auto-detection's set); answers whether it can be used. */
export async function loadGrammar(grammar: string): Promise<boolean> {
  if (grammar === 'auto') return loadDetector();
  return (await Promise.all(needed(grammar).map(loadOne))).every(Boolean);
}

/** Highlights `code` with a loaded grammar (or by detection, for `auto`); null when the grammar isn't loaded. */
export function highlight(code: string, grammar: string): Highlighted | null {
  if (!core || !grammarReady(grammar)) return null;
  if (!code) return { ranges: [], detected: null };
  if (grammar === 'auto') {
    const detected = detector && detectLanguage(code, detector);
    return { ranges: detected ? htmlToRanges(core.highlight(code, { language: detected, ignoreIllegals: true }).value) : [], detected };
  }
  return { ranges: htmlToRanges(core.highlight(code, { language: grammar, ignoreIllegals: true }).value), detected: null };
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#x27': "'", '#39': "'" };

const decodeEntity = (name: string): string => {
  if (name in ENTITIES) return ENTITIES[name]!;
  if (name.startsWith('#x')) return String.fromCodePoint(parseInt(name.slice(2), 16));
  if (name.startsWith('#')) return String.fromCodePoint(parseInt(name.slice(1), 10));
  return `&${name};`;
};

/**
 * Reads highlight.js's HTML (nested `<span class>` and escaped text) as ranges over the plain text: each range is a
 * stretch of text with every class of the spans around it.
 */
export function htmlToRanges(html: string, keepPlain = false): TokenRange[] {
  const ranges: TokenRange[] = [];
  const open: string[] = [];
  let offset = 0;
  const push = (length: number) => {
    if (!length) return;
    const classes = open.filter(Boolean).join(' ');
    const last = ranges.at(-1);
    if (last && last.to === offset && last.classes === classes) last.to += length;
    else ranges.push({ from: offset, to: offset + length, classes });
    offset += length;
  };
  const tag = /<(\/?)span([^>]*)>|&(#?[a-z0-9]+);/gi;
  let at = 0;
  for (let match = tag.exec(html); match; match = tag.exec(html)) {
    push(match.index - at);
    at = match.index + match[0].length;
    if (match[3] !== undefined) push(decodeEntity(match[3]).length);
    else if (match[1]) open.pop();
    else open.push(/class="([^"]*)"/.exec(match[2] ?? '')?.[1] ?? '');
  }
  push(html.length - at);
  return keepPlain ? ranges : ranges.filter(range => range.classes);
}
