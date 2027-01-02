/** A tab's chip is its link: a click goes to the tab, reading or editing, as Alt-Enter does on a selected one. */
import { tabOfRef } from '@openartifactsai/docs-core';
import type { Node as PMNode } from 'prosemirror-model';
import { Plugin } from 'prosemirror-state';
import { getDocs } from '../app/store.ts';
import { openTab } from './actions.ts';

/** The tab a node is a chip for, while the doc has it; null for any other node, and for a chip of a tab gone. */
export function chippedTab(node: PMNode): string | null {
  const id = node.type.name === 'mention' ? tabOfRef(node.attrs.ref) : null;
  return id && getDocs().project?.files.some(file => file.id === id) ? id : null;
}

export function tabChipPlugin(): Plugin {
  return new Plugin({
    props: {
      // Only a click: a drag over the chip, and Shift-click, still select it with the text around.
      handleClickOn(_view, _pos, node, _nodePos, event, direct) {
        const tab = direct && event.button === 0 && !event.shiftKey ? chippedTab(node) : null;
        if (!tab) return false;
        openTab(tab);
        return true;
      },
    },
  });
}
