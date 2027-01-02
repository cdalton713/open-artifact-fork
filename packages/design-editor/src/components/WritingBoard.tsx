import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PREVIEW_CHANNEL, escapeAttribute, type PreviewInput, type PreviewStatus } from '@openartifactsai/dc';

import { useView } from '../state/view.ts';

function previewShell(script: string): string {
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  const policy = "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  return `<!doctype html><html data-board-preview><head>
    <meta http-equiv="Content-Security-Policy" content="${policy}">
    <style>
      body { margin: 0; overflow: hidden }
      [data-preview-box], [data-dc-pending] { background: rgb(127 127 127 / .2) }
      [data-dc-pending] { display:inline-block; width:3em; height:.7em; color:transparent; overflow:hidden; vertical-align:baseline }
      [data-preview-anchor] { color:LinkText; text-decoration:underline }
    </style>
    <script nonce="${nonce}" src="${escapeAttribute(script)}"></script>
  </head><body></body></html>`;
}

interface WritingBoardProps {
  path: string;
  source: string;
  whole: boolean;
  runtime: string;
  width: number;
  height: number;
  hidden: boolean;
}

export function WritingBoard({ path, source, whole, runtime, width, height, hidden }: WritingBoardProps) {
  const shell = useMemo(() => previewShell(runtime), [runtime]);
  const port = useRef<MessagePort | null>(null);
  const [retired, retire] = useState(false);
  useLayoutEffect(() => () => {
    port.current?.close();
    port.current = null;
    const view = useView.getState();
    if (view.frames[path]?.preview) view.dropFrame(path);
  }, [path]);
  useEffect(() => {
    port.current?.postMessage({ text: source, whole } satisfies PreviewInput);
  }, [source, whole]);
  if (retired) return null;
  return <iframe
    title={path}
    data-writing-board={path}
    sandbox="allow-scripts"
    tabIndex={-1}
    srcDoc={shell}
    style={{ width, height, position: whole ? 'absolute' : undefined, pointerEvents: 'none', visibility: hidden ? 'hidden' : undefined }}
    className="block border-0"
    onLoad={event => {
      const frame = event.currentTarget;
      if (!frame.contentWindow) return;
      // A navigation replaces the isolated document. Do not connect it to the project.
      if (port.current) {
        port.current.close();
        port.current = null;
        if (useView.getState().frames[path]?.preview) useView.getState().dropFrame(path);
        retire(true);
        return;
      }
      const channel = new MessageChannel();
      port.current = channel.port1;
      channel.port1.onmessage = ({ data }: MessageEvent<PreviewStatus>) => {
        if (data !== 'drawn' || port.current !== channel.port1 || !frame.isConnected) return;
        frame.dataset.ready = '';
        useView.getState().frame(path, { preview: true, booted: false, errors: [] });
      };
      frame.contentWindow.postMessage(PREVIEW_CHANNEL, '*', [channel.port2]);
      channel.port1.postMessage({ text: source, whole } satisfies PreviewInput);
    }}
  />;
}
