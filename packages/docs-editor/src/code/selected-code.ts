/** A code block selected whole: what is said of it, and Enter, which goes to the Source button of a drawn one. */
import { announce, modKey } from '@openartifactsai/editor-kit';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { type EditorState, NodeSelection, Plugin } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { type ContentsHint, barKey, hintsToSay, isPageContents, lessonsOf, stillOnContents } from './contents.ts';
import { drawnName, liveKind } from './languages.ts';

/** What is said when a code block is selected: how to reach its Source button, and by `keys` its actions. */
export function codeSelected(language: string | null, source: boolean, keys: string | null): string {
  const live = liveKind(language);
  if (!live) return keys ? uiFormat`Code block selected, press ${keys} to reach its actions` : uiText('Code block selected');
  if (live === 'mermaid') {
    if (source && keys) return uiFormat`Diagram selected, press Enter to reach its Source button, or ${keys} to reach its actions`;
    if (source) return uiText('Diagram selected, press Enter to reach its Source button');
    return keys ? uiFormat`Diagram selected, press ${keys} to reach its actions` : uiText('Diagram selected');
  }
  const name = drawnName(language)!;
  if (source && keys) return uiFormat`${name} selected, press Enter to reach its Source button, or ${keys} to reach its actions`;
  if (source) return uiFormat`${name} selected, press Enter to reach its Source button`;
  return keys ? uiFormat`${name} selected, press ${keys} to reach its actions` : uiFormat`${name} selected`;
}

function selectedCode({ selection }: EditorState): NodeSelection | null {
  return selection instanceof NodeSelection && selection.node.type.name === 'codeBlock' && !isPageContents(selection.node) ? selection : null;
}

function sourceButton(view: EditorView, at: number): HTMLButtonElement | null {
  const block = view.nodeDOM(at);
  return block instanceof HTMLElement ? block.querySelector<HTMLButtonElement>('.code-block-toggle:not(:disabled)') : null;
}

function selectedWords(view: EditorView, { node, from }: NodeSelection, now: number): string {
  const offered: ContentsHint[] = [];
  if (view.editable && view.dom.ownerDocument.hasFocus()) {
    if (sourceButton(view, from)) offered.push('links');
    offered.push('actions');
  }
  const say = hintsToSay(lessonsOf(view), offered, now);
  return codeSelected(node.attrs.language as string | null, say.has('links'), say.has('actions') ? `${modKey()}F6` : null);
}

export function selectedCodePlugin(): Plugin {
  return new Plugin({
    props: {
      handleKeyDown(view, event) {
        if (event.key !== 'Enter' || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false;
        const selected = selectedCode(view.state);
        const button = selected && sourceButton(view, selected.from);
        if (!button) return false;
        event.preventDefault();
        button.focus({ focusVisible: true } as FocusOptions);
        if (button.ownerDocument.activeElement !== button) return false;
        lessonsOf(view).links.learned = true;
        return true;
      },
    },
    view(editorView) {
      const learnBar = (event: KeyboardEvent): void => {
        if (barKey(event) && editorView.editable && editorView.hasFocus() && selectedCode(editorView.state)) lessonsOf(editorView).actions.learned = true;
      };
      const win = editorView.dom.ownerDocument.defaultView;
      win?.addEventListener('keydown', learnBar, true);
      return {
        update(view, previous) {
          const now = Date.now();
          const was = selectedCode(previous);
          if (was) stillOnContents(lessonsOf(view), now);
          const on = selectedCode(view.state);
          if (on && !(was && was.node === on.node)) announce(selectedWords(view, on, now));
        },
        destroy() {
          win?.removeEventListener('keydown', learnBar, true);
        },
      };
    },
  });
}
