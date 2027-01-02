import { runsText, type TextBoxNode, type TextNode } from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';

/** What an empty text shows on the canvas in place of its words. */
export interface EmptyHint {
  words: string;
  /** Shown only under the pointer: every empty text except a heading. */
  onHover: boolean;
}

/** The hint of a text or text box with no words; null once it has some. */
export function emptyHint(node: TextNode | TextBoxNode): EmptyHint | null {
  const paragraphs = node.kind === 'text' ? [node] : node.blocks;
  const first = paragraphs[0];
  if (first?.kind !== 'text') return null;
  if (paragraphs.some((block) => block.kind !== 'text' || runsText(block.runs).trim())) return null;
  const heading = first.tag !== 'p';
  return { words: heading ? uiText('Title') : uiText('Text'), onHover: !heading };
}
