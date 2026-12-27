/**
 * Which language a block of code without one is in. The highlighter ranks the grammars; its pick counts only when the
 * text also shows something that language alone is written with, so prose, logs and tables stay plain.
 */
import type { HLJSApi } from 'highlight.js';

/** The least the highlighter has to be sure of its pick. */
const LEAST_RELEVANCE = 4;
/** Longer text is not looked at. */
const MOST_TEXT = 4096;
const KEPT = 256;

/** One pattern that holds where any of `ways` does. `~` stands for the spaces and tabs between words, if any. */
const anyOf = (flags: string, ways: readonly string[]): RegExp => new RegExp(ways.map(way => `(?:${way.replaceAll('~', '[ \\t]*')})`).join('|'), flags);
const raw = String.raw;

const JS_NAME = raw`[\w$]+`;
const SCRIPT = anyOf('m', [
  // Arrow functions, and calls and blocks that end or open a line
  raw`\)~=>`,
  raw`=>~[{(]`,
  raw`\(~[A-Za-z_$][\w$]*~=>`,
  raw`\);~$`,
  raw`\)~\{~$`,
  raw`^~[}\])]+[;,]?~$`,
  // Declarations
  raw`^~(?:const|let|var)[ \t]+(?:${JS_NAME}~[=:]|[{[])`,
  raw`^~import[ \t]+[{*\w$][^\n]*\bfrom\b`,
  raw`^~export[ \t]+(?:default|const|let|function|class|type|interface|enum|async|\*|\{)`,
  raw`\bfunction~[\w$]*~\([^\n()]*\)[^\n{]*\{`,
  raw`\binterface[ \t]+${JS_NAME}~\{`,
]);

const MARKUP = anyOf('', [raw`</[A-Za-z][^<>]*>`, raw`<[A-Za-z][^<>]*/>`]);

const PY_NAME = raw`[A-Za-z_]\w*`;
const PY_PATH = raw`[A-Za-z_][\w.]*`;
const PY_MODULE = raw`[\w.]+(?:[ \t]+as[ \t]+\w+)?`;
const PYTHON = anyOf('m', [
  raw`^~(?:async[ \t]+)?(?:def|class)[ \t]+${PY_NAME}~[(:]`,
  raw`^~@${PY_PATH}(?:\([^\n]*\))?~\n~(?:async[ \t]+)?(?:def|class)\b`,
  raw`^~import[ \t]+${PY_MODULE}(?:~,~${PY_MODULE})*~$`,
  raw`^~from[ \t]+[\w.]+[ \t]+import\b`,
  // Statements that open a block with a colon
  raw`^~(?:if|elif|while)[ \t]+(?:not[ \t]+)?${PY_PATH}(?:~(?:\(|\[|==|!=|<|>|%|[ \t](?:in|is|not|and|or)[ \t])[^\n]*)?:~$`,
  raw`^~(?:async[ \t]+)?for[ \t]+${PY_NAME}(?:~,~${PY_NAME})*[ \t]+in[ \t]+\S[^\n]*:~$`,
  raw`^~(?:async[ \t]+)?with[ \t]+[\w.]+\([^\n]*:~$`,
  raw`^~except(?:[ \t]+[A-Za-z_][\w.,() \t]*)?:~$`,
  raw`^~${PY_PATH}~(?:=|\+=|-=|\*=)~(?:["'[{(\d-]|${PY_PATH}[([])`,
]);

const SQL_NAME = raw`[\w."\x60]+`;
const SQL_STATEMENT = anyOf('im', [
  raw`\bselect\s+(?:distinct\s+|top\s+\d+\s+)?(?:\*|case\s+when\b|${SQL_NAME}(?:\([^()\n]*\))?\s*(?:,|\s(?:from|as)\b))`,
  raw`\bupdate\s+${SQL_NAME}\s+set\s+${SQL_NAME}~=`,
  raw`\binsert\s+into\s+${SQL_NAME}\s*(?:\(|values\b|select\b)`,
  raw`\bdelete\s+from\s+${SQL_NAME}\s*(?:where\b|;|$)`,
  raw`\bcreate\s+(?:table|index|view)\s+(?:if\s+not\s+exists\s+)?${SQL_NAME}\s*(?:\(|as\b|on\b)`,
  raw`\balter\s+table\s+${SQL_NAME}\s+(?:add|drop|alter|rename|modify)\b`,
  raw`\bdrop\s+(?:table|index|view)\s+(?:if\s+exists\s+)?${SQL_NAME}~(?:;|$)`,
]);
const SQL_CLAUSE = /\b(?:from|where|set|values|join|group[ \t]+by|order[ \t]+by|into|table)\b/i;

/** A property with its value inside braces: closed by a semicolon, or a hyphenated one closed by the brace. */
const CSS_PROPERTY = anyOf('', [raw`[{;]\s*[A-Za-z-]+~:[^{};]*;`, raw`[{;]\s*[A-Za-z]+-[A-Za-z-]+~:[^{};]*\}`]);

/** The ruled line of a text table, which would read as a pipe or options. */
const TABLE_RULE = anyOf('m', [raw`^~\|?~:?-{3,}:?~(?:\|~:?-{3,}:?~)+\|?~$`, raw`^~\+-{3,}(?:\+-{3,})*\+~$`]);
const SHELL = anyOf('m', [
  raw`^#!`,
  raw`\$\{?[A-Za-z_]\w*`,
  raw`^~[^|\s][^|\n]*\|~[a-z][\w.-]*(?:[ \t]|$)`,
  raw`&&`,
  // A command with an option or a path
  raw`^~(?:\$[ \t]+)?[a-z./][\w./-]*[ \t]+(?:-{1,2}[A-Za-z][\w-]*\b|\.{1,2}/|\x7e/|/[\w.-]+/)`,
]);

const YAML_KEY = raw`[\w."'/-]+:`;
const YAML = anyOf('m', [
  raw`^~(?:- )?${YAML_KEY}~\n[ \t]+(?:- |${YAML_KEY}(?:[ \t]|$))`,
  raw`^~- ${YAML_KEY}[ \t][^\n]*\n[ \t]+${YAML_KEY}(?:[ \t]|$)`,
  raw`^~${YAML_KEY}[ \t]+[|>][-+]?~$`,
]);
const YAML_START = new RegExp(raw`^---[ \t]*\n[ \t]*${YAML_KEY}(?:[ \t]|$)`);

const JSON_KEY = anyOf('', [raw`"[^"\n]*"~:`]);

/** A whole JSON object or list with something in it. */
function isJson(code: string): boolean {
  const text = code.trim();
  if (!/^[[{]/.test(text)) return false;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && Object.keys(value).length > 0;
  } catch {
    return false;
  }
}

/** The languages that can be found, and what each is known by. */
const EVIDENCE: Readonly<Record<string, (code: string) => boolean>> = {
  typescript: code => SCRIPT.test(code),
  html: code => MARKUP.test(code),
  json: code => isJson(code) || (/^\s*[[{]/.test(code) && JSON_KEY.test(code)),
  python: code => PYTHON.test(code),
  sql: code => SQL_STATEMENT.test(code) && SQL_CLAUSE.test(code) && /[*;=<>()]/.test(code),
  css: code => code.includes('{') && CSS_PROPERTY.test(code),
  bash: code => !TABLE_RULE.test(code) && SHELL.test(code),
  yaml: code => YAML.test(code) || YAML_START.test(code),
};

/** The languages {@link detectLanguage} answers. */
export const DETECTED: readonly string[] = Object.keys(EVIDENCE);

/** Whether `code` shows what only `language` is written with. */
export const looksLike = (language: string, code: string): boolean => EVIDENCE[language]?.(code) ?? false;

function detect(code: string, hljs: HLJSApi): string | null {
  if (isJson(code)) return 'json';
  if (!DETECTED.some(language => looksLike(language, code))) return null;
  const best = hljs.highlightAuto(code, [...DETECTED]);
  for (const pick of [best, best.secondBest]) {
    if (!pick?.language || (pick.relevance ?? 0) < LEAST_RELEVANCE) return null;
    if (looksLike(pick.language, code)) return pick.language;
  }
  return null;
}

const found = new Map<string, string | null>();

/** The language of `code`, or null when nothing shows for sure. `hljs` holds a grammar for each of {@link DETECTED}. */
export function detectLanguage(code: string, hljs: HLJSApi): string | null {
  if (code.length > MOST_TEXT || !code.trim()) return null;
  if (!found.has(code)) {
    const [oldest] = found.keys();
    if (oldest !== undefined && found.size >= KEPT) found.delete(oldest);
    found.set(code, detect(code, hljs));
  }
  return found.get(code) ?? null;
}
