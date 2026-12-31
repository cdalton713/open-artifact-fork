/** A version's text, drawn read-only in the page's schema, with what it changed highlighted when asked. */
import type { DocState } from '@openartifactsai/docs-core';
import { uiText } from '@openartifactsai/ui/language';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { clipboardWords } from '../editor/node-views.ts';
import { editorNodeViews } from '../editor/DocEditor.tsx';
import { type LiveLayer, liveLayer } from '../embeds/layer.ts';
import { liveRoomsPlugin, READ_TEXT } from '../embeds/plugin.ts';
import { readFormulasPlugin } from '../formula/plugin.ts';
import { readTablesPlugin } from '../tables/plugin.ts';
import { type Comparison, compareVersions } from './compare.ts';
import { scriptAttributes } from '../editor/script.ts';
import { handleReadLinkClick } from '../selbar/links.ts';
import { changesPlugin, previewDocOf } from './preview-doc.ts';

interface VersionTextProps {
  /** The version, or a comparison of two (from {@link compareVersions}) to draw with its changes highlighted. */
  doc: DocState | Comparison;
  /** A version to compare `doc` with here; `null` or left out draws `doc` as it is. */
  base?: DocState | null;
  /** The change the strip is on: ringed, and scrolled to when it changes. */
  active?: string | null;
  /** What a picture whose bytes are gone says in its place. */
  missWords?: string;
  /** Hears the view each time its text is drawn, before it is seen, and `null` once it goes. */
  onDraw?: (view: EditorView | null) => void;
  /** The text is the doc as it stands: its links to places in the doc are followed, and artifacts show in it. */
  followsDoc?: boolean;
}

export const VERSION_IMAGE_MISS = uiText('Image isn’t available for this version');

export function VersionText({ doc, base = null, active = null, missWords = VERSION_IMAGE_MISS, onDraw, followsDoc = false }: VersionTextProps): ReactNode {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const layer = useRef<LiveLayer | null>(null);
  const drawn = useMemo(() => {
    try {
      return previewDocOf(base ? compareVersions(base, doc) : doc);
    } catch {
      return previewDocOf(doc);
    }
  }, [doc, base]);
  const stateOf = () => EditorState.create({ doc: drawn.doc, plugins: [readTablesPlugin(), changesPlugin(drawn.changes, active), ...(base ? [] : [readFormulasPlugin()]), ...(followsDoc ? [liveRoomsPlugin()] : [])] });

  useLayoutEffect(() => {
    if (!host.current) return;
    const editor = new EditorView(host.current, {
      state: stateOf(),
      nodeViews: editorNodeViews(),
      clipboardTextSerializer: clipboardWords,
      editable: () => false,
      attributes: state => ({ class: 'doc-text doc-version-text', 'aria-readonly': 'true', 'aria-label': uiText('Version preview'), ...scriptAttributes(state.doc) }),
      dispatchTransaction: () => undefined,
      handleDOMEvents: { click: (view, event) => handleReadLinkClick(view, event, followsDoc) },
    });
    view.current = editor;
    if (followsDoc) layer.current = liveLayer(editor, READ_TEXT);
    return () => {
      onDraw?.(null);
      layer.current?.destroy();
      layer.current = null;
      editor.destroy();
      view.current = null;
    };
    // The view is made once; later docs replace its state below.
  }, []);

  useLayoutEffect(() => {
    if (!view.current) return;
    view.current.updateState(stateOf());
    layer.current?.update();
    onDraw?.(view.current);
  }, [drawn, active]);

  useEffect(() => {
    if (!active || !host.current) return;
    const id = CSS.escape(active);
    const target = host.current.querySelector(`[data-change-id="${id}"]:not(.vh-moved)`) ?? host.current.querySelector(`[data-change-id="${id}"]`);
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [active, drawn]);

  // A picture whose bytes are gone (deleted for everyone since) says so in its place.
  useEffect(() => {
    const at = host.current;
    if (!at) return;
    const missing = (img: HTMLImageElement) => {
      const box = img.closest<HTMLElement>('.doc-media') ?? img;
      const miss = document.createElement('span');
      miss.className = 'inline-flex min-h-16 w-full items-center justify-center rounded border border-dashed border-line px-3 py-4 text-[12px] text-fg-muted';
      miss.textContent = missWords;
      miss.dataset.testid = 'version-image-miss';
      miss.title = missWords;
      box.replaceChildren(miss);
    };
    const onError = (event: Event) => {
      if (event.target instanceof HTMLImageElement) missing(event.target);
    };
    at.addEventListener('error', onError, true);
    // One that failed before this listened (its bytes already known to be gone).
    for (const img of at.querySelectorAll<HTMLImageElement>('img[src]')) if (img.complete && img.naturalWidth === 0 && !img.classList.contains('ProseMirror-separator')) missing(img);
    return () => at.removeEventListener('error', onError, true);
  }, [missWords]);

  return <div ref={host} className="relative" data-version-preview="" />;
}
