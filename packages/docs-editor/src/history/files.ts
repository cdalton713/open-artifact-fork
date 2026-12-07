/** The files a document holds: each picture or file added to a tab, in the order it sits there. */
import { type Block, type DocState, isAtom } from '@openartifactsai/docs-core';

export interface AddedFile {
  /** Where its bytes are (`blob/<id>` or an address); a file used twice in a tab is listed once. */
  key: string;
  tab: string;
  name: string;
  mime: string;
  attrs: Record<string, unknown>;
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** The files in a tab's text, tables and lists included. */
export function filesIn(doc: DocState, tab: string): AddedFile[] {
  const files: AddedFile[] = [];
  const seen = new Set<string>();
  const walk = (blocks: readonly Block[]) => {
    for (const block of blocks) {
      for (const item of block.inline ?? []) {
        if (!isAtom(item) || item.atom !== 'media') continue;
        const attrs = item.attrs ?? {};
        const key = text(attrs.blob) || text(attrs.src) || text(attrs.url);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        files.push({ key, tab, name: text(attrs.name) || text(attrs.alt) || 'Image', mime: text(attrs.mime), attrs });
      }
      if (block.children) walk(block.children);
    }
  };
  walk(doc.blocks);
  return files;
}
