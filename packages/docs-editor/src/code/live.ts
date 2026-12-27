/** Draws a live block's source: CSV and Markdown at once, formulas and diagrams through renderers loaded on first use. */
import { csvToHtml, markdownToHtml } from '@openartifactsai/docs-core';
import { uiText } from '@openartifactsai/ui/language';
import type mermaidApi from 'mermaid/dist/mermaid.core.mjs';
import { finishDiagram } from './diagram-finish.ts';
import { type DiagramMode, type DiagramType, diagramConfig, diagramType } from './diagram-theme.ts';
import type { LiveKind } from './languages.ts';
import { type RenderError, diagramError, shortReport } from './render-error.ts';

export type LiveResult = { ok: true; html: string } | ({ ok: false } & RenderError);

export const EMPTY_TEXT: Record<LiveKind, string> = {
  csv: uiText('Empty table'),
  latex: uiText('Empty formula'),
  markdown: uiText('Empty markdown'),
  mermaid: uiText('Empty diagram'),
};

const failed = (message: string, at: RenderError['at'] = null): LiveResult => ({ ok: false, message, at });

type Katex = typeof import('katex').default;

let katex: Katex | null = null;
let katexLoad: Promise<unknown> | null = null;

/** Fetches the formula renderer, once; a failed fetch is tried again by the next formula that asks. */
export function loadFormulas(): Promise<unknown> {
  katexLoad ??= Promise.all([import('katex'), import('./katex-css.ts')]).then(
    ([module]) => {
      katex = module.default;
    },
    (error: unknown) => {
      katexLoad = null;
      throw error;
    },
  );
  return katexLoad;
}

export const formulasReady = (): boolean => katex !== null;

/** The one class a formula's source may carry in: the one its marked stretches are found again by. */
export const MARK_CLASS = 'formula-mark';

const FORMULA = {
  throwOnError: true,
  strict: 'ignore',
  trust: (context: { command: string; class?: string }) => context.command === '\\htmlClass' && context.class?.startsWith(MARK_CLASS) === true,
} as const;

function formula(source: string, inLine: boolean): LiveResult {
  if (!katex) return failed(uiText('Loading formula renderer…'));
  try {
    return { ok: true, html: katex.renderToString(source, { ...FORMULA, displayMode: !inLine }) };
  } catch (error) {
    if (!(error instanceof katex.ParseError)) return failed(error instanceof Error ? error.message : String(error));
    const { position, length } = error;
    return failed(error.rawMessage, typeof position === 'number' ? { position, length: typeof length === 'number' && length > 0 ? length : 1 } : null);
  }
}

/** Draws every kind but diagrams, at once. A formula needs its renderer loaded first; `inLine`, it is set for a line of text. */
export function renderNow(kind: Exclude<LiveKind, 'mermaid'>, source: string, inLine = false): LiveResult {
  if (kind === 'latex') return formula(source, inLine);
  return { ok: true, html: kind === 'csv' ? csvToHtml(source) : markdownToHtml(source) };
}

let mermaid: typeof mermaidApi | null = null;
let mermaidLoad: Promise<typeof mermaidApi> | null = null;
let mermaidFailed = 0;
/** After a failed load, diagrams don't ask for the renderer again for this long. */
const RETRY_AFTER = 30_000;

/** How far the diagram renderer has got: here, on its way, or not to be had. */
export const diagramsState = (): 'ready' | 'loading' | 'failed' => (mermaid ? 'ready' : mermaidFailed && !mermaidLoad ? 'failed' : 'loading');

function loadDiagrams(): Promise<typeof mermaidApi> {
  if (mermaid) return Promise.resolve(mermaid);
  if (!mermaidLoad && mermaidFailed && Date.now() - mermaidFailed < RETRY_AFTER) return Promise.reject(new Error('not loaded'));
  mermaidLoad ??= import('mermaid/dist/mermaid.core.mjs').then(
    module => (mermaid = module.default),
    (error: unknown) => {
      mermaidLoad = null;
      mermaidFailed = Date.now();
      throw error;
    },
  );
  return mermaidLoad;
}

export function diagramMode(): DiagramMode {
  const theme = document.documentElement.getAttribute('data-theme');
  const dark = theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  return dark ? 'dark' : 'light';
}

/** The text around `block`, which its diagram is set in; the page's zoom is taken off, since the drawing is zoomed with it. */
function typeAround(block: Element): DiagramType {
  const style = getComputedStyle(block);
  const zoom = 'currentCSSZoom' in block && typeof block.currentCSSZoom === 'number' && block.currentCSSZoom > 0 ? block.currentCSSZoom : 1;
  const lead = Number.parseFloat(style.lineHeight);
  return diagramType({ size: Number.parseFloat(style.fontSize) / zoom || 16, lead: Number.isFinite(lead) ? lead / zoom : null, weight: Number.parseInt(style.fontWeight, 10) || 400, family: style.fontFamily });
}

let setUp = '';
let queue: Promise<unknown> = Promise.resolve();
let serial = 0;

/** The renderer keeps state while it works, so diagrams are drawn one at a time. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work);
  queue = next.catch(() => undefined);
  return next;
}

function setUpFor(api: typeof mermaidApi, mode: DiagramMode, type: DiagramType): void {
  const wanted = JSON.stringify([mode, type]);
  if (wanted === setUp) return;
  api.initialize(diagramConfig(mode, type));
  setUp = wanted;
}

async function drawDiagram(api: typeof mermaidApi, source: string): Promise<LiveResult> {
  const id = `code-diagram-${++serial}`;
  try {
    const { svg } = await api.render(id, source);
    const holder = document.createElement('div');
    holder.innerHTML = svg;
    const drawing = holder.querySelector('svg');
    if (!drawing) return failed('diagram render error');
    finishDiagram(drawing);
    return { ok: true, html: holder.innerHTML };
  } catch (error) {
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
    return failed(error instanceof Error ? shortReport(error.message) : 'diagram render error');
  }
}

/** Draws a diagram for `block`, in its text and the page's light or dark mode; null when the renderer can't be loaded. */
export async function renderDiagram(source: string, block: Element): Promise<LiveResult | null> {
  const mode = diagramMode();
  let api: typeof mermaidApi;
  try {
    api = await loadDiagrams();
  } catch {
    return null;
  }
  // Words are measured to size their boxes: the font has to be here.
  await document.fonts?.ready.catch(() => undefined);
  const type = typeAround(block);
  return inTurn(async () => {
    setUpFor(api, mode, type);
    try {
      await api.parse(source);
    } catch (error) {
      return { ok: false as const, ...diagramError(error, source) };
    }
    return drawDiagram(api, source);
  });
}
