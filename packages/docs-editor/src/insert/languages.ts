/** The languages a code block can be made in from the slash menu. */
import { LIVE_ALIASES } from '@openartifactsai/docs-core';
import { uiText } from '@openartifactsai/ui/language';

export interface CodeLanguage {
  /** What the code block's `language` attr is set to. */
  key: string;
  label: string;
  /** The English name, found by typing it too when the label is in the reader's language. */
  name?: string;
  aliases: readonly string[];
  /** Words that find it in the slash menu only. */
  slashOnly?: readonly string[];
  /** Named in the bar when a block has it, but offered in no list: the slash menu inserts it on its own. */
  unlisted?: boolean;
}

/** Search words in English and in the reader's language, each once. */
const searchWords = (english: string, said: string): string[] => [...new Set(`${english} ${said}`.split(' '))];

export const CODE_LANGUAGES: readonly CodeLanguage[] = [
  { key: 'csv', label: 'CSV', aliases: LIVE_ALIASES.csv },
  { key: 'latex', label: 'LaTeX', aliases: LIVE_ALIASES.latex, slashOnly: searchWords('math formula equation', uiText('math formula equation')) },
  { key: 'markdown', label: 'Markdown', aliases: LIVE_ALIASES.markdown },
  { key: 'mermaid', label: 'Mermaid', aliases: LIVE_ALIASES.mermaid, slashOnly: searchWords('diagram flowchart graph', uiText('diagram flowchart graph')) },
  { key: 'plain', label: uiText('Plain Text'), name: 'Plain Text', aliases: ['text', 'txt', 'plaintext', 'none'] },
  { key: 'bash', label: 'Bash', aliases: ['sh', 'shell', 'zsh'] },
  { key: 'css', label: 'CSS', aliases: [] },
  { key: 'html', label: 'HTML', aliases: [] },
  { key: 'javascript', label: 'JavaScript', aliases: ['js', 'jsx'] },
  { key: 'json', label: 'JSON', aliases: [] },
  { key: 'lean', label: 'Lean', aliases: ['lean4'] },
  { key: 'python', label: 'Python', aliases: ['py'] },
  { key: 'sql', label: 'SQL', aliases: [] },
  { key: 'typescript', label: 'TypeScript', aliases: ['ts', 'tsx'] },
  { key: 'xml', label: 'XML', aliases: [] },
  { key: 'yaml', label: 'YAML', aliases: ['yml'] },
  { key: 'toc', label: uiText('Table of contents'), aliases: [], unlisted: true },
];

/** The languages a query of two letters or more names (by key, label, alias or slash word). */
export function languagesFor(query: string): CodeLanguage[] {
  const wanted = query.toLowerCase();
  if (wanted.length < 2) return [];
  return CODE_LANGUAGES.filter(
    language =>
      !language.unlisted &&
      (language.key.startsWith(wanted) ||
      language.label.toLowerCase().startsWith(wanted) ||
      language.name?.toLowerCase().startsWith(wanted) ||
      language.aliases.some(alias => alias.startsWith(wanted)) ||
      (language.slashOnly ?? []).some(word => word.startsWith(wanted))),
  );
}
