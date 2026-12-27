/** The languages a code block offers, how they read in the bar, and which grammar highlights each. */
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { CODE_LANGUAGES, type CodeLanguage } from '../insert/languages.ts';

export type { CodeLanguage };
export { CODE_LANGUAGES };

/** Languages drawn live above their source: a table, a formula, a preview, a diagram. */
export type LiveKind = 'csv' | 'latex' | 'markdown' | 'mermaid';

const LIVE: ReadonlySet<string> = new Set<LiveKind>(['csv', 'latex', 'markdown', 'mermaid']);

/** Languages with a grammar to highlight them; plain text and drawn tables and diagrams have none. */
const HIGHLIGHTED: ReadonlySet<string> = new Set(['bash', 'css', 'html', 'javascript', 'json', 'latex', 'lean', 'markdown', 'python', 'sql', 'typescript', 'xml', 'yaml']);

/** The language a stored name means: by key or alias, ignoring case. */
export function findLanguage(name: string | null | undefined): CodeLanguage | null {
  if (!name) return null;
  const wanted = name.trim().toLowerCase();
  return CODE_LANGUAGES.find(language => language.key === wanted || language.aliases.includes(wanted)) ?? null;
}

export function liveKind(name: string | null | undefined): LiveKind | null {
  const key = findLanguage(name)?.key;
  return key && LIVE.has(key) ? (key as LiveKind) : null;
}

/** What a drawn block of `language` is called; null for code that isn't drawn. */
export function drawnName(language: string | null): string | null {
  const live = liveKind(language);
  if (!live) return null;
  const { label } = findLanguage(language)!;
  return live === 'mermaid' ? uiFormat`${label} diagram` : uiFormat`${label} block`;
}

/** No language to speak of: none stored, or plain text. */
export const isUntagged = (name: string | null | undefined): boolean => !name || findLanguage(name)?.key === 'plain';

/** The grammar for a stored language: null for none, `auto` when the block names no language or one the page has not. */
export function grammarFor(name: string | null | undefined): string | 'auto' | null {
  const key = findLanguage(name)?.key;
  return !key ? 'auto' : HIGHLIGHTED.has(key) ? key : null;
}

/** What the language button reads: the language's name, or `auto` with the grammar that was detected. */
export function languageLabel(name: string | null | undefined, detected?: string | null): string {
  if (!name) return detected ? uiFormat`auto (${detected})` : uiText('auto');
  return findLanguage(name)?.label ?? name;
}
