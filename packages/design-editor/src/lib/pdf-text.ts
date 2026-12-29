/**
 * The PDF's invisible text layer and links: placed on a page by
 * `@openartifactsai/export-kit`, plus the outline entry of an artboard's pages.
 */

import { centeredBaseline, groupLines, levelScripts, type TextLine, type Word } from '@openartifactsai/export-kit';

export { pageLinks, pageRuns, type PdfLinkBox, type PdfRun } from '@openartifactsai/export-kit';

/** Keep a PDF selection centered on the painted text, including a raised digit beside a word. */
export function artboardLines(words: readonly Word[]): TextLine[] {
  const measured = words.map(word => {
    const height = word.turn ? word.right - word.left : word.bottom - word.top;
    return height > 0 && height < word.size ? { ...word, size: height } : word;
  });
  return groupLines(levelScripts(measured, centeredBaseline), centeredBaseline);
}

/** The outline entry of a page: the artboard's title on its first page only. */
export function pageBookmark(title: string, index: number): string | undefined {
  return index === 0 ? title : undefined;
}
