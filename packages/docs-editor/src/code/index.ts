/**
 * Code blocks: highlighting, the language picker, Copy code, live CSV, formula, Markdown and diagram blocks, and tables
 * of contents. A diagram can be opened on its own.
 */
import type { Node as PMNode } from 'prosemirror-model';
import type { Decoration, EditorView } from 'prosemirror-view';
import { fillSlot } from '../app/slots.ts';
import { addEditorExtension } from '../editor/DocEditor.tsx';
import { CodeBlockView } from './code-view.ts';
import { isPageContents } from './contents.ts';
import { ContentsView, contentsPlugin } from './contents-view.ts';
import { DiagramView } from './DiagramView.tsx';
import { activeBlockPlugin, highlightPlugin } from './highlight-plugin.ts';
import './code.css';

addEditorExtension({
  plugins: () => [highlightPlugin(), activeBlockPlugin(), contentsPlugin()],
  nodeViews: {
    codeBlock: (node: PMNode, view: EditorView, getPos: () => number | undefined, decorations: readonly Decoration[]) =>
      isPageContents(node) ? new ContentsView(node, view, getPos, decorations) : new CodeBlockView(node, view, getPos, decorations),
  },
});
fillSlot('overlay', 'code-diagram', DiagramView, 34);
