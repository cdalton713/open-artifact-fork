/** The language a PDF of the deck is marked with: the one its slides declare, unless their words say otherwise. */

import { contradictsLanguage, inferTextLanguage, pdfLanguage, UNKNOWN_LANGUAGE } from '@openartifactsai/export-kit';
import { nodeText, type Slide, type SlideNode } from '@openartifactsai/slides-core';

const primaryOf = (tag: string | undefined): string | undefined => tag?.split('-')[0]!.toLowerCase();

/** How many characters are declared in each language; under `undefined`, those nothing is said of. */
function declaredLengths(slides: readonly Slide[]): Map<string | undefined, number> {
  const lengths = new Map<string | undefined, number>();
  const count = (node: SlideNode, around: string | undefined): void => {
    if (node.kind === 'box') return node.children.forEach((child) => count(child, around));
    if (node.kind === 'shape') return node.label && count(node.label, around);
    if (node.kind === 'textbox') return node.blocks.forEach((block) => count(block, node.lang ?? around));
    if (node.kind !== 'text' && node.kind !== 'list' && node.kind !== 'table') return;
    const language = (node.kind === 'table' ? undefined : node.lang) ?? around;
    lengths.set(language, (lengths.get(language) ?? 0) + nodeText(node).length);
  };
  for (const slide of slides) for (const node of slide.children) count(node, slide.lang);
  return lengths;
}

/** The language more than half of the text is declared in, in its most used form; none for English, which nobody has to choose. */
export function declaredLanguage(slides: readonly Slide[]): string | undefined {
  const lengths = declaredLengths(slides);
  const shares = new Map<string | undefined, number>();
  let total = 0;
  for (const [tag, length] of lengths) {
    total += length;
    shares.set(primaryOf(tag), (shares.get(primaryOf(tag)) ?? 0) + length);
  }
  const [main] = [...shares].find(([, length]) => length * 2 > total) ?? [];
  if (!main || main === 'en') return undefined;
  const forms = [...lengths].filter(([tag]) => primaryOf(tag) === main);
  return forms.reduce((most, form) => (form[1] > most[1] ? form : most))[0];
}

/** The language of the deck, from what its slides declare and the text shown on them. */
export function deckLanguage(slides: readonly Slide[], text: string, uiLanguage: string | undefined): string {
  const declared = declaredLanguage(slides);
  const language = pdfLanguage({ declared: declared && !contradictsLanguage(text, declared) ? [declared] : [], text, uiLanguage });
  return language === UNKNOWN_LANGUAGE ? inferTextLanguage(text, uiLanguage) : language;
}
