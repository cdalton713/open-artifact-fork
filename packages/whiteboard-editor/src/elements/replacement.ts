import { DEFAULT_TEXT_PROFILE as profile } from '@openartifactsai/whiteboard-core';
import { markCoverage, withUniformMark } from './mark-across.ts';
import { textListChoice } from './rich-text.ts';

interface ContentKind {
  type: string;
}

const textKinds = new Set(['text', 'shape', 'note']);

export function canReplaceContent(incoming: ContentKind, existing: ContentKind): boolean {
  return incoming.type === existing.type || (textKinds.has(incoming.type) && textKinds.has(existing.type));
}

function inheritList(incoming: string, existing: string): string {
  const kind = textListChoice(existing);
  if (!kind || kind === 'none' || textListChoice(incoming) !== 'none') return incoming;
  let next = 1;
  const lines = incoming.replace(/^.*\S.*$/gm, words => (kind === 'ul' ? '- ' : `${next++}. `) + words);
  return [...lines].length <= profile.cap ? lines : incoming;
}

export function inheritTextStyle(incoming: string, existing: string): string {
  let result = inheritList(incoming, existing);
  for (const mark of ['bold', 'italic', 'underline', 'strike'] as const) {
    if (!markCoverage(existing, profile, mark).all) continue;
    result = withUniformMark(result, profile, mark);
  }
  return result;
}
