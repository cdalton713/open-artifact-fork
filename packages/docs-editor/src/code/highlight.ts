/**
 * Syntax highlighting with highlight.js, loaded on first use with each grammar fetched when a block needs it. The
 * result is a list of classed ranges over the block's text, which the plugin turns into decorations.
 */
import type { HLJSApi, LanguageFn } from 'highlight.js';
import { DETECTED, detectLanguage } from './detect-language.ts';
import { countedGrammar, piecesAllowed, piecesIn, withinBudget } from './highlight-budget.ts';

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
  /** Set when the text takes too long to highlight, or makes too many pieces, and so has no colours. */
  tooMuch?: true;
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

/** A link's text ends at the first place it can: trying every later one as well is what makes a run of open brackets slow. */
async function markdown(): Promise<GrammarModule> {
  const { default: grammar } = await import('highlight.js/lib/languages/markdown');
  return {
    default: hljs => {
      const language = grammar(hljs);
      for (const mode of language.contains) {
        if (typeof mode !== 'object' || !mode.returnBegin) continue;
        for (const link of mode.variants ?? []) {
          const begin = link.begin instanceof RegExp ? link.begin.source : String(link.begin);
          const [, text, target] = /^\\\[(.+)(\.\*\?\\[\])])$/.exec(begin) ?? [];
          if (text && target) link.begin = String.raw`\[(?=(${text}))\1${target}`;
        }
      }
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
  markdown,
  python,
  sql: () => import('highlight.js/lib/languages/sql'),
  typescript,
  xml,
  yaml: () => import('highlight.js/lib/languages/yaml'),
};

/** Languages written inside others: scripts and styles in a page, markup in a script or a note. */
const HOLDS: Readonly<Record<string, readonly string[]>> = {
  html: ['css', 'javascript', 'xml'],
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
        hljs.registerLanguage(grammar, countedGrammar(module.default));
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

/** `code` in a loaded grammar: without colours when that takes too long, or makes too many pieces. */
function inGrammar(hljs: HLJSApi, code: string, language: string, detected: string | null): Highlighted {
  const html = withinBudget(code.length, () => {
    const { value, errorRaised } = hljs.highlight(code, { language, ignoreIllegals: true });
    return errorRaised ? null : value;
  });
  if (html === null || piecesIn(html) > piecesAllowed(code.length)) return { ranges: [], detected, tooMuch: true };
  return { ranges: htmlToRanges(html), detected };
}

/** Highlights `code` with a loaded grammar (or by detection, for `auto`); null when the grammar isn't loaded. */
export function highlight(code: string, grammar: string): Highlighted | null {
  if (!core || !grammarReady(grammar)) return null;
  if (!code) return { ranges: [], detected: null };
  if (grammar !== 'auto') return inGrammar(core, code, grammar, null);
  const detected = detector && detectLanguage(code, detector);
  return detected ? inGrammar(core, code, detected, detected) : { ranges: [], detected };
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
