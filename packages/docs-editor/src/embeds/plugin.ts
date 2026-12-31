/** Links to artifacts that stand by themselves in the text: shown in the page when their address says so, with the way there and back beside them. */
import { editorInCard } from '@openartifactsai/editor-kit';
import { uiText } from '@openartifactsai/ui/language';
import { type EditorState, Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { redo, undo } from '../editor/edit-history.ts';
import { suggestingNow } from '../suggest/mode.ts';
import { artifactLines, onArtifactsTold, shownArtifact } from './artifacts.ts';
import { type LiveText, liveLayer } from './layer.ts';
import { type LinkParagraph, showAsLink, showInPage, sizeInPage } from './live-paragraph.ts';

const roomsKey = new PluginKey<DecorationSet>('live-artifact-rooms');

const roomsOf = ({ doc }: EditorState): DecorationSet => DecorationSet.create(doc, artifactLines(doc).flatMap(({ key, pos, node }) =>
  (key === null ? [] : [Decoration.node(pos, pos + node.nodeSize, { 'data-live-embed': key })])));

/** Names the paragraphs whose artifacts show, so the room under them can be left. */
export function liveRoomsPlugin(): Plugin {
  return new Plugin<DecorationSet>({
    key: roomsKey,
    state: {
      init: (_config, state) => roomsOf(state),
      apply: (tr, rooms, _before, state) => (tr.docChanged ? roomsOf(state) : rooms),
    },
    props: { decorations: state => roomsKey.getState(state) },
  });
}

/** The paragraph the caret is in, when it holds one link to an artifact. */
function caretLine({ doc, selection }: EditorState): LinkParagraph | undefined {
  if (!(selection instanceof TextSelection) || !selection.empty || selection.$from.depth !== 1) return undefined;
  const pos = selection.$from.before();
  return artifactLines(doc).find(line => line.pos === pos);
}

function switchShown(view: EditorView): void {
  const line = caretLine(view.state);
  if (!line || !view.editable) return;
  view.dispatch((line.key === null ? showInPage : showAsLink)(view.state, line, { addressOnly: suggestingNow() }));
}

function offerButton(view: EditorView, line: LinkParagraph): { button: HTMLButtonElement; stop: () => void } {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'live-embed-offer';
  button.contentEditable = 'false';
  button.setAttribute('aria-label', line.key === null ? uiText('Show in page') : uiText('Show as link'));
  const tell = (): void => { button.hidden = line.key === null && !shownArtifact(line.link, false); };
  tell();
  button.addEventListener('mousedown', event => event.preventDefault());
  button.addEventListener('click', event => {
    event.preventDefault();
    switchShown(view);
  });
  return { button, stop: onArtifactsTold(tell) };
}

function offerPlugin(): Plugin {
  const stops = new WeakMap<Node, () => void>();
  let editable = (): boolean => false;
  return new Plugin({
    view(view) {
      editable = () => view.editable;
      return {};
    },
    props: {
      decorations(state) {
        const line = editable() && !editorInCard() ? caretLine(state) : undefined;
        if (!line) return null;
        return DecorationSet.create(state.doc, [Decoration.widget(line.pos + line.node.nodeSize - 1, view => {
          const { button, stop } = offerButton(view, line);
          stops.set(button, stop);
          return button;
        }, { side: 2, marks: [], ignoreSelection: true, stopEvent: () => true, destroy: node => stops.get(node)?.(), key: `${line.key === null ? 'show' : 'link'} ${line.href}` })]);
      },
    },
  });
}

/** The artifacts a text shows, drawn over an editor. */
function layerPlugin(): Plugin {
  return new Plugin({
    view(view) {
      const text: LiveText = {
        editable: () => view.editable,
        resize(line, { width, height }) {
          const [was, tall] = line.link.live ?? [0, 0];
          const tr = view.editable ? sizeInPage(view.state, line, [width ?? was, height ?? tall]) : null;
          if (tr) view.dispatch(tr);
        },
        entered({ to }) {
          const { doc, selection } = view.state;
          if (view.composing || (selection.empty && selection.head === to)) return;
          view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, to)));
        },
        left: () => view.focus(),
        undo: () => { undo(view.state, view.dispatch); },
        redo: () => { redo(view.state, view.dispatch); },
      };
      const layer = liveLayer(view, text);
      let editable = view.editable;
      return {
        update(_view, before) {
          if (before.doc === view.state.doc && editable === view.editable) return;
          editable = view.editable;
          layer.update();
        },
        destroy: () => layer.destroy(),
      };
    },
  });
}

export const liveArtifactsPlugins = (): Plugin[] => [liveRoomsPlugin(), offerPlugin(), layerPlugin()];

/** How a text that is only read shows them. */
export const READ_TEXT: LiveText = {
  editable: () => false,
  resize: () => undefined,
  entered: () => undefined,
  left: frame => frame.blur(),
  undo: () => undefined,
  redo: () => undefined,
};
