/**
 * Code blocks: highlighting, their language, Copy, CSV, formulas, Markdown and diagrams drawn over a source that opens
 * and closes, and tables of contents. A diagram can be opened on its own.
 */
import type { Node as PMNode } from 'prosemirror-model';
import type { Decoration, DecorationSource, EditorView } from 'prosemirror-view';
import { fillSlot } from '../app/slots.ts';
import { addEditorExtension } from '../editor/DocEditor.tsx';
import { CodeBlockView } from './code-view.ts';
import { isPageContents } from './contents.ts';
import { ContentsView, contentsPlugin } from './contents-view.ts';
import { codePlugin } from './code-plugin.ts';
import { selectedCodePlugin } from './selected-code.ts';
import { DiagramView } from './DiagramView.tsx';
import { activeBlockPlugin, highlightPlugin } from './highlight-plugin.ts';
import './code.css';

addEditorExtension({
  plugins: () => [highlightPlugin(), activeBlockPlugin(), contentsPlugin(), selectedCodePlugin(), codePlugin()],
  nodeViews: {
    codeBlock: (node: PMNode, view: EditorView, getPos: () => number | undefined, decorations: readonly Decoration[], inner: DecorationSource) =>
      isPageContents(node) ? new ContentsView(node, view, getPos, decorations) : new CodeBlockView(node, view, getPos, decorations, inner),
  },
});
fillSlot('overlay', 'code-diagram', DiagramView, 34);
