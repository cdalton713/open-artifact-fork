import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { renderTemplate } from '../render.ts';
import { previewPage } from '../preview.ts';
import { PREVIEW_CHANNEL, previewFeed, type PreviewInput, type PreviewStatus } from '../preview-stream.ts';

/** This entry point has an opaque origin and no project, component loader or board API. */
export function listenForPreview(): void {
  if (window.origin !== 'null' || window.parent === window) return;
  const attach = (event: MessageEvent<unknown>) => {
    const port = event.ports[0];
    if (!port || event.source !== parent || event.data !== PREVIEW_CHANNEL) return;
    window.removeEventListener('message', attach);
    const host = document.createElement('div');
    host.style.display = 'contents';
    host.dataset.dcRoot = '';
    document.body.append(host);
    const send = (status: PreviewStatus) => port.postMessage(status);
    const root = createRoot(host);
    let visible = false;
    let families: string[] | undefined;
    const feed = previewFeed({
      time: () => performance.now(),
      schedule(callback, ms) {
        const id = setTimeout(callback, ms);
        return () => clearTimeout(id);
      },
    }, (text, final) => {
      const page = previewPage(text, families);
      if (families && !page?.ready) {
        if (final) send('incomplete');
      } else if (page) {
        const output = renderTemplate(page.model, page.values, {
          stamp: true, head: document.head, streaming: true, importComponent: () => null, globalComponent: () => null,
        });
        flushSync(() => root.render(output));
        host.getBoundingClientRect();
        if (!visible && host.querySelector('[data-dc-tpl]')) {
          visible = true;
          send('drawn');
        }
      }
      return visible;
    });
    port.onmessage = (message: MessageEvent<PreviewInput | null>) => {
      const input = message.data;
      if (!input || typeof input !== 'object') return;
      if ('text' in input && typeof input.text === 'string') {
        families = Array.isArray(input.faces) ? input.faces : undefined;
        feed.write(input.text, input.whole === true);
      } else if ('bytes' in input && input.bytes instanceof ArrayBuffer && typeof input.family === 'string') {
        const font = new FontFace(input.family, input.bytes, { weight: String(input.weight) });
        document.fonts.add(font);
      }
    };
    window.addEventListener('pagehide', () => {
      feed.close();
      port.close();
      root.unmount();
    }, { once: true });
  };
  window.addEventListener('message', attach);
}
