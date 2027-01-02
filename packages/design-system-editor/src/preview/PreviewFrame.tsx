/**
 * A live component preview: `components/<Comp>/preview.html` in its own
 * sandboxed frame, with the system loaded first — the tokens (compiled
 * from the working copy, so token edits show at once), `bundle.css`, the
 * libraries and `bundle.js`.
 *
 * The frame is sandboxed like a design board (`allow-scripts
 * allow-same-origin`): previews are written into this project by the same
 * agent as everything else, and browsers refuse loopback requests from an
 * opaque-origin `srcdoc` frame, so without the page's origin a preview could
 * not load the bundle, fonts or images from the local type server. It
 * reports uncaught errors by `postMessage`, which the card shows with a fix
 * button.
 * Frames mount when scrolled near, or for printing, and stay mounted.
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { AlertTriangle } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { compileTokensCss, parseCardMarker, type Library } from '@openartifactsai/design-system-core';
import { Button, cn } from '@openartifactsai/ui';
import { useModel, type SystemModel } from '../model/model.ts';
import { projectUrl } from '../colors/color.ts';
import { askToFixPreview } from '../agent/agent.ts';
import { useView } from '../app/view.ts';
import { useFiles } from '../sync/files.ts';
import { useHostedFonts } from '../typography/fonts.ts';
import { usePrinting } from './print.ts';
import { liveScript } from '../component-cards/live-props.ts';
import { pageLinkScript, type PageLinkMessage } from '../own-pages/own-page-links.ts';
import { PREVIEW_FOCUS_HOLD } from './preview-focus.ts';
import { PREVIEW_REDUCED_MOTION_CSS, PREVIEW_STILL_DRAWINGS } from './preview-motion.ts';

/** CDN builds (jsDelivr) for libraries a bundle expects as globals (UMD builds only exist up to React 18). */
function libraryUrl(library: Library): string | null {
  if (library.file) return projectUrl(library.file);
  const major = Number(/^\d+/.exec(library.version)?.[0] ?? NaN);
  if ((library.name === 'react' || library.name === 'react-dom') && major >= 16 && major <= 18) {
    const file = library.name === 'react' ? 'react.production.min.js' : 'react-dom.production.min.js';
    return `https://cdn.jsdelivr.net/npm/${library.name}@${library.version}/umd/${file}`;
  }
  return null;
}

/** Escapes text for an attribute. */
const attr = (text: string): string => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * The `srcdoc` of a preview, or of one of the system's own pages: addresses in
 * it resolve against `address`, and `first` runs ahead of its markup. A `bare`
 * page is shown as written, without the margin reset or the error report.
 */
export function previewDocument(address: string, preview: string, head: string, id: string, { bare = false, first = '' } = {}): string {
  const base = `<base href="${attr(address)}">`;
  const report = `<script>(function(){var id=${JSON.stringify(id)};function send(m){try{parent.postMessage({openArtifactsPreviewError:String(m).slice(0,600),id:id},'*')}catch(e){}}addEventListener('error',function(e){send(e.message||'Error')});addEventListener('unhandledrejection',function(e){send(e.reason&&e.reason.message||e.reason)});})();</script>`;
  // Browsers leave backgrounds off paper unless the page asks to keep its colors.
  const reset = bare
    ? ''
    : 'html,body{margin:0}:where(html){text-autospace:normal;font-kerning:normal}:where(code,pre,kbd,samp){text-autospace:no-autospace}';
  const style = `<style>${reset}@media print{html{-webkit-print-color-adjust:exact;print-color-adjust:exact}}</style>`;
  const inject = `${base}${first}${bare ? '' : report}${PREVIEW_FOCUS_HOLD}${PREVIEW_STILL_DRAWINGS}${style}${PREVIEW_REDUCED_MOTION_CSS}${head}`;
  const body = preview.replace(/^\s*<!--\s*@dsCard[\s\S]*?-->\s*/, '');
  const match = /<head(\s[^>]*)?>/i.exec(body);
  if (match) return `${body.slice(0, match.index + match[0].length)}${inject}${body.slice(match.index + match[0].length)}`;
  return `<!doctype html><html><head><meta charset="utf-8">${inject}</head><body>${body}</body></html>`;
}

/** The head every preview loads, per model and hosted fonts (a string, so frames only reload when it really changes). */
const heads = new WeakMap<SystemModel, Map<string, string>>();

/** What every preview loads before its own markup. */
export function useSystemHead(): string {
  const model = useModel();
  const hosted = useHostedFonts((s) => s.urls);
  const selected = useView((s) => s.theme);
  const theme = model.tokens.themes.find((t) => t.id === selected)?.id ?? model.tokens.themes[0]!.id;
  const fontsKey = Object.values(hosted).sort().join(' ');
  let byFonts = heads.get(model);
  if (!byFonts) heads.set(model, (byFonts = new Map()));
  const key = `${theme}:${fontsKey}`;
  let head = byFonts.get(key);
  if (head === undefined) {
    const { tokens, index, files } = model;
    const css = compileTokensCss(tokens, { fontUrl: (file) => projectUrl(file) }).replace(/<\/style/gi, '<\\/style');
    // A content version in the URL reloads frames when the agent rewrites a file.
    const listing = useFiles.getState().listing;
    const versioned = (path: string): string => `${projectUrl(path)}?v=${(listing[path]?.hash ?? '').slice(0, 12)}`;
    const parts = [`<script>document.documentElement.dataset.theme=${JSON.stringify(theme)}</script><style>${css}</style>`];
    // Hosted (Google) families the tokens name.
    for (const url of fontsKey ? fontsKey.split(' ') : []) parts.push(`<link rel="stylesheet" href="${attr(url)}">`);
    if (files.has('components/bundle.css')) parts.push(`<link rel="stylesheet" href="${attr(versioned('components/bundle.css'))}">`);
    for (const library of index.libraries) {
      const url = library.file ? versioned(library.file) : libraryUrl(library);
      if (url) parts.push(`<script src="${attr(url)}"></script>`);
    }
    if (files.has('components/bundle.js')) parts.push(`<script src="${attr(versioned('components/bundle.js'))}"></script>`);
    head = parts.join('');
    byFonts.clear();
    byFonts.set(key, head);
  }
  return head;
}

let nextId = 0;
const NONE_MISSING: string[] = [];

export interface PreviewFrameProps {
  component: string;
  /** Layout width the preview was designed at (scaled down to fit). */
  designWidth?: number;
  /** Height at the design width. */
  height?: number;
  className?: string;
  /** Mount right away instead of when scrolled near. */
  eager?: boolean;
  /** Set when the frame shows one of the system's own pages: it keeps the height given, and its links are handled. */
  page?: {
    /** Project path of the page. */
    path: string;
    html: string;
    /** A plain page: nothing of the system is loaded ahead of it. */
    bare: boolean;
    onLink: (link: PageLinkMessage) => void;
  };
}

/** One preview. */
export function PreviewFrame({ component, designWidth, height, className, eager = false, page }: PreviewFrameProps) {
  const written = useFiles((s) => s.texts[`components/${component}/preview.html`]);
  const preview = page ? page.html : written;
  const systemHead = useSystemHead();
  const head = page?.bare ? '' : systemHead;
  const missingFiles = useModel().missingPreviews;
  const missing = page?.bare ? NONE_MISSING : missingFiles;
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [visible, setVisible] = useState(eager);
  const printing = usePrinting();
  if (printing && !visible) setVisible(true);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const id = useMemo(() => `preview-${++nextId}`, []);
  const marker = preview ? parseCardMarker(preview) : null;
  const layoutWidth = designWidth ?? marker?.width;
  const minHeight = height ?? marker?.height ?? 120;
  const [contentHeight, setContentHeight] = useState(0);
  const rowHeight = page ? minHeight : Math.max(minHeight, contentHeight);
  const observer = useRef<ResizeObserver | null>(null);
  useEffect(() => () => observer.current?.disconnect(), []);
  const fit = () => {
    observer.current?.disconnect();
    const body = frame.current?.contentDocument?.body;
    if (!body) return;
    const measure = () => {
      const bottom = Math.ceil(body.getBoundingClientRect().height);
      setContentHeight(Math.min(4000, bottom));
    };
    observer.current = new ResizeObserver(measure);
    observer.current.observe(body);
    measure();
  };

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const resize = new ResizeObserver(() => setWidth(element.clientWidth));
    resize.observe(element);
    setWidth(element.clientWidth);
    if (eager) return () => resize.disconnect();
    const seen = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          seen.disconnect();
        }
      },
      { rootMargin: '400px' },
    );
    seen.observe(element);
    return () => {
      resize.disconnect();
      seen.disconnect();
    };
  }, [eager]);

  const onLink = page?.onLink;
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as { openArtifactsPreviewError?: string; openArtifactsPageLink?: PageLinkMessage; id?: string } | null;
      if (event.source !== frame.current?.contentWindow || !data || data.id !== id) return;
      if (data.openArtifactsPageLink) onLink?.(data.openArtifactsPageLink);
      else if (typeof data.openArtifactsPreviewError === 'string') setError(data.openArtifactsPreviewError);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [id, onLink]);

  const version = useFiles((s) => s.preview);
  const pagePath = page?.path;
  const bare = page?.bare;
  const srcDoc = useMemo(() => {
    if (!preview || !visible || missing.length) return null;
    const address = projectUrl(pagePath ?? `components/${component}/`);
    return previewDocument(address, preview, head, id, { bare, first: pagePath === undefined ? '' : pageLinkScript(address, id, version) });
  }, [preview, visible, component, head, id, missing, pagePath, bare, version]);
  useEffect(() => setError(null), [srcDoc]);

  const problem = bare ? null : missing.length === 1
    ? uiFormat`Previews can\u2019t run: ${missing[0]} is missing.`
    : missing.length ? uiFormat`Previews can\u2019t run: ${missing.length} files are missing. ${missing.join(', ')}` : error;

  const scale = layoutWidth && width ? Math.min(1, width / layoutWidth) : 1;
  const frameWidth = layoutWidth && width ? layoutWidth : width;

  return (
    <div ref={box} aria-busy={(printing && srcDoc !== null && width > 0 && loaded !== srcDoc) || undefined}
      className={cn('relative w-full overflow-hidden bg-white', className)} style={{ height: rowHeight * scale }}>
      {srcDoc && width ? (
        <iframe
          ref={frame}
          title={page ? component : uiFormat`${component} preview`}
          tabIndex={page ? 0 : undefined}
          sandbox="allow-scripts allow-same-origin"
          onLoad={() => {
            setLoaded(srcDoc);
            if (!page) fit();
          }}
          srcDoc={srcDoc}
          className="absolute left-0 top-0 block border-0"
          style={{ width: frameWidth, height: rowHeight, transform: `scale(${scale})`, transformOrigin: '0 0' }}
        />
      ) : null}
      {preview === undefined ? <div className="flex size-full items-center justify-center text-[12px] text-fg-subtle">{uiText('No preview')}</div> : null}
      {problem ? (
        <div className="absolute inset-x-2 bottom-2 flex items-center gap-2 rounded-lg bg-surface/95 px-2 py-1.5 text-[12px] text-fg shadow-popup">
          <AlertTriangle className="size-3.5 shrink-0 text-danger" />
          <span className="min-w-0 flex-1 truncate" title={problem}>
            {problem}
          </span>
          <Button size="sm" onClick={() => void askToFixPreview(component, problem)}>
            {uiText('Ask agent to fix')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * A component rendered from the bundle with the given props (the live
 * props popover): the frame loads once per system head and re-renders on
 * each props change by message, without a reload.
 */
export function LivePropsFrame({ component, props, height = 160, className }: { component: string; props: Record<string, unknown>; height?: number; className?: string }) {
  const head = useSystemHead();
  const namespace = useModel().index.namespace;
  const frame = useRef<HTMLIFrameElement>(null);
  const [error, setError] = useState<string | null>(null);
  const id = useMemo(() => `live-${++nextId}`, []);
  const latest = useRef(props);
  latest.current = props;
  // The first props go in the document; later ones by message.
  const srcDoc = useMemo(() => previewDocument(projectUrl(`components/${component}/`), `<div id="root" style="padding:16px"></div>${liveScript(namespace, component, latest.current, id)}`, head, id), [component, namespace, head, id]);
  useEffect(() => {
    setError(null);
    frame.current?.contentWindow?.postMessage({ id, openArtifactsProps: props }, '*');
  }, [props, id]);
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as { openArtifactsPreviewError?: string; id?: string } | null;
      if (event.source !== frame.current?.contentWindow || !data || data.id !== id || typeof data.openArtifactsPreviewError !== 'string') return;
      setError(data.openArtifactsPreviewError);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [id]);
  return (
    <div className={cn('relative', className)}>
      <iframe ref={frame} title={uiFormat`${component} with live props`} sandbox="allow-scripts allow-same-origin" srcDoc={srcDoc} className="block w-full border-0 bg-white" style={{ height }} />
      {error ? (
        <div className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-danger/10 px-2 py-1 text-[11px] text-danger">
          <AlertTriangle className="size-3 shrink-0" />
          <span className="truncate">{error}</span>
        </div>
      ) : null}
    </div>
  );
}
