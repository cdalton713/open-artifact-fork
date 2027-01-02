/** What a person was proposing in a tab that is gone, proposed in a new tab. */
import { type Block, docToJson } from '@openartifactsai/docs-core';
import { newSuggestionId } from '../suggest/mode.ts';
import type { TabSync } from '../sync/tab-sync.ts';

/** Proposes `blocks` in a new tab, unless they are there already or on their way: a page closed since may have sent them. */
export async function proposeOnce(sync: TabSync, blocks: readonly Block[]): Promise<void> {
  await sync.takeLeft();
  await sync.settled();
  if (sync.shadow.blocks.every(({ type, inline }) => type === 'paragraph' && !inline?.length)) {
    const { content } = docToJson({ rev: 1, blocks: [...blocks] });
    sync.write([{ op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'blocks', from: { kind: 'inline', content } }, suggest: newSuggestionId() }]);
  }
  await sync.settled();
}
