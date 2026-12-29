/**
 * Clipboard payloads of the design editor and their encoding: the payload
 * rides in clipboard HTML inside a marker attribute (base64 JSON), next to
 * the elements' own source so other apps get usable HTML.
 */

import { applySplices, escapeAttribute, getAttribute, parseDcDocument, parseTemplate, type Splice } from '@openartifactsai/dc';
import type { LayerFields } from './layer-fields.ts';
import { fileRedirector, type GrowthLimit } from './project-references.ts';
import type { BoardEntry, CanvasNote } from '@openartifactsai/design-core';

/** Copied elements of one artboard. */
export interface ElementsPayload {
  kind: 'elements';
  board: string;
  /** The elements' template source. */
  html: string[];
  /** The project it came from (pastes into the same artboard use the source as is). */
  from?: string;
  /**
   * Per element, its rendered markup when its source depends on the
   * artboard (loops, conditions, components, values): what a paste into
   * another artboard uses. `null` when the source stands on its own.
   */
  rendered?: (string | null)[];
  /** Visible list rows and scalar placeholders, without the artboard's data arrays. */
  fields?: (LayerFields | null)[];
  /** Style rules of the artboard that apply to the elements, carried into another artboard's helmet. */
  css?: string[];
  /**
   * Per element, where it sat in its artboard when copied (against the
   * root), with what it computed: pastes into an artboard keep them apart
   * as they were. Missing when the page could not be measured.
   */
  boxes?: CopiedBox[];
  /**
   * The elements as standalone HTML (computed styles inline), for other
   * apps. Written to the clipboard, not kept in the marker.
   */
  standalone?: string;
  /** Where the artboard sat on the canvas when copied (the parts of a selection across files). */
  at?: { x: number; y: number };
}

/** Copied artboards and notes. */
export interface ObjectsPayload {
  kind: 'objects';
  externalCode?: boolean;
  boards: { path: string; entry: BoardEntry; source: string }[];
  notes: CanvasNote[];
}

/**
 * The elements of a selection across files: each artboard's elements as an
 * elements payload of their own. Artboards and notes are not copied along.
 */
export interface MixedPayload {
  kind: 'mixed';
  elements: ElementsPayload[];
}

/** What a copy holds. */
export type ClipboardPayload = (ElementsPayload | ObjectsPayload | MixedPayload) & {
  /** Bytes for pastes into a different editor. Never fetch addresses from the clipboard. */
  transfer?: { tab: string; images: [string, string][] };
};

/**
 * Copied elements of several artboards in the simplest shape that holds
 * them: one artboard's elements stay an elements payload; `null` when
 * there are none.
 */
export function joinedPayload(elements: readonly ElementsPayload[]): ElementsPayload | MixedPayload | null {
  const parts = elements.filter((part) => part.html.length);
  if (!parts.length) return null;
  if (parts.length === 1) return parts[0]!;
  return { kind: 'mixed', elements: [...parts] };
}

/** A copied element's border box against its artboard's root, and its computed layout. */
export interface CopiedBox {
  left: number;
  top: number;
  width: number;
  height: number;
  computed: Record<string, string>;
}

export const MARKER = 'data-open-artifacts-design';
/** {@link MARKER} before the rename: a copy made in an editor from then (a tab left open across the update) still pastes. */
const LEGACY_MARKER = 'data-open-artifact-design';


/* -------------------------------- encoding ------------------------------- */

function encode(payload: ClipboardPayload): string {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  // Keep each spread small. Full chunks are multiples of three so only the final one may need padding.
  const chunkSize = 3 * 4096;
  const encoded: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    encoded.push(btoa(String.fromCharCode(...chunk)));
  }
  return encoded.join('');
}

/** Markup captured for a row can itself contain pictures. Reject malformed fields before visiting them. */
function validFields(info: LayerFields | null): boolean {
  if (info === null) return true;
  if (!info?.values || typeof info.values !== 'object' || !Array.isArray(info.loops)) return false;
  const entries = Object.entries(info.values);
  if (entries.length > 200 || !entries.every(([key, value]) => key !== '__proto__' && key !== 'constructor' &&
    (value === null || typeof value === 'boolean' || Number.isFinite(value) || (typeof value === 'string' && value.length <= 4000)))) return false;
  return info.loops.every(loop => loop && Number.isSafeInteger(loop.at) && loop.at >= 0 && typeof loop.field === 'string' &&
    typeof loop.html === 'string' && loop.html.length <= 200_000 && !/<script(?:\s|>)/i.test(loop.html));
}

function decode(text: string): ClipboardPayload | null {
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
    const value = JSON.parse(new TextDecoder().decode(bytes)) as ClipboardPayload;
    if (!value || typeof value !== 'object') return null;
    if (value.kind === 'objects') {
      if (!Array.isArray(value.boards) || !Array.isArray(value.notes)) return null;
      if (!value.boards.every(b => b && typeof b.path === 'string' && typeof b.source === 'string' && b.entry &&
          [b.entry.x, b.entry.y, b.entry.w, b.entry.h].every(Number.isFinite) && b.entry.w > 0 && b.entry.h > 0 &&
          (b.entry.title === undefined || typeof b.entry.title === 'string'))) return null;
      if (!value.notes.every(n => n && Number.isFinite(n.x) && Number.isFinite(n.y))) return null;
      return value;
    }
    const elements = value.kind === 'mixed' ? value.elements : [value];
    if (!Array.isArray(elements)) return null;
    for (const part of elements) {
      if (part?.kind !== 'elements' || typeof part.board !== 'string' || !Array.isArray(part.html) || !part.html.every((html: unknown) => typeof html === 'string')) return null;
      if (part.fields !== undefined && (!Array.isArray(part.fields) || part.fields.length !== part.html.length || !part.fields.every(validFields))) return null;
    }
    return value;
  } catch {
    return null;
  }
}

/** The clipboard flavours of a payload. */
export function clipboardData(payload: ClipboardPayload): { html: string; text: string } {
  if (payload.kind === 'elements') {
    // Other apps get the standalone rendering: the source needs this artboard's styles, data and components.
    const { standalone, ...kept } = payload;
    const body = standalone ?? payload.html.join('\n');
    return { html: `<meta ${MARKER}="${encode(kept)}">${body}`, text: body };
  }
  if (payload.kind === 'mixed') {
    // Other apps get the standalone HTML; the marker keeps the source.
    const kept = { ...payload, elements: payload.elements.map(({ standalone: _standalone, ...part }) => part) };
    const body = payload.elements.map((part) => part.standalone ?? part.html.join('\n')).join('\n');
    return { html: `<meta ${MARKER}="${encode(kept)}">${body}`, text: body };
  }
  const text = [...payload.boards.map((b) => b.entry.title ?? b.path), ...payload.notes.map((n) => n.kind === 'section' ? n.name : n.text).filter(Boolean)].join('\n');
  return { html: `<meta ${MARKER}="${encode(payload)}">`, text };
}

/** Reads our payload out of clipboard HTML. */
export function payloadFromHtml(html: string): ClipboardPayload | null {
  const match = new RegExp(`(?:${MARKER}|${LEGACY_MARKER})="([^"]*)"`).exec(html);
  if (match) return decode(match[1]!);
  const external = /\bdata-appifact-object=["']([A-Za-z0-9+/=]+)["']/.exec(html);
  if (!external) return null;
  try {
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(external[1]!), c => c.charCodeAt(0)));
    const value = JSON.parse(decoded);
    if (value?.appifact !== 1 || value.kind !== 'design-artboards' || !Array.isArray(value.data?.artboards)) return null;
    const boards: Extract<ClipboardPayload, { kind: 'objects' }>['boards'] = [];
    const stems = new Set<string>();
    for (const board of value.data.artboards) {
      if (!board || typeof board.src !== 'string' || typeof board.stem !== 'string' || !board.stem || stems.has(board.stem) || board.stem.includes('/') || ![board.dx, board.dy, board.w, board.h].every(Number.isFinite) || board.w <= 0 || board.h <= 0) return null;
      stems.add(board.stem);
      boards.push({ path: board.stem + '.dc.html', source: board.src, entry: { x: board.dx, y: board.dy, w: board.w, h: board.h, title: board.stem } });
    }
    return boards.length ? { kind: 'objects', externalCode: true, boards, notes: [] } : null;
  } catch { return null; }
}

/** Redirect imports and prototype links to other boards in the same paste. */
export function remapBoardReferences(
  source: string, path: string, names: ReadonlyMap<string, string>,
  parts?: ReadonlyMap<string, string>, remaining?: GrowthLimit,
): string {
  const template = parseDcDocument(source).template;
  if (!template) return source;
  const base = new URL(path, 'https://artifact.invalid/');
  const edits: Splice[] = [];
  for (const element of parseTemplate(template.text).elements) {
    const imported = element.tag === 'dc-import';
    const attr = getAttribute(element, imported ? 'name' : 'href');
    if (!attr?.value || (!imported && element.tag !== 'a')) continue;
    let url: URL;
    try { url = new URL(imported ? attr.value + '.dc.html' : attr.value, base); } catch { continue; }
    if (url.origin !== base.origin) continue;
    let target: string;
    try { target = decodeURIComponent(url.pathname.slice(1)); } catch { continue; }
    const renamed = names.get(target);
    if (!renamed) continue;
    const baseParts = (names.get(path) ?? '').split('/').slice(0, -1);
    const other = renamed.split('/');
    while (baseParts.length && baseParts[0] === other[0]) {
      baseParts.shift();
      other.shift();
    }
    const relative = '../'.repeat(baseParts.length) + other.join('/');
    const value = imported ? relative.replace(/\.dc\.html$/, '') : relative + url.search + url.hash;
    if (value !== attr.value) edits.push({ start: template.start + attr.start, end: template.start + attr.end, text: `${attr.name}="${escapeAttribute(value)}"` });
  }
  // Scripts can also refer to the other screens, e.g. a click handler.
  // Scope automatic redirects to URL-bearing attributes and source code so
  // captions that happen to mention a file keep their spelling.
  const redirects = new Map([...names, ...(parts ?? [])]);
  const ambiguous = new Set<string>();
  const dir = (name: string) => name.slice(0, name.lastIndexOf('/') + 1);
  for (const [from, to] of names) {
    const file = from.slice(dir(from).length);
    if (!file || !from.includes('/')) continue;
    ambiguous.add(file);
    if (dir(path) === dir(from) && dir(names.get(path) ?? path) === dir(to)) redirects.set(file, to.slice(dir(to).length));
  }
  const limit = remaining && { left: Math.min(remaining.left, Math.max(0, 2 * 1024 * 1024 - new TextEncoder().encode(source).length)) };
  const initial = limit?.left;
  const redirect = fileRedirector(redirects, ambiguous, limit);
  const rewrite = (start: number, end: number) => {
    const part = source.slice(start, end);
    const text = redirect(part);
    if (text !== part) edits.push({ start, end, text });
  };
  for (const node of parseTemplate(source).elements) {
    if ((node.tag === 'script' || node.tag === 'style') && node.closeStart >= 0) rewrite(node.openEnd, node.closeStart);
    for (const attr of node.attrs) {
      if (node.tag === 'a' && attr.name.toLowerCase() === 'href') continue;
      if (/^(?:src|srcset|poster|href|xlink:href|style|background|data-props)$/i.test(attr.name)) rewrite(attr.start, attr.end);
    }
  }
  if (remaining && limit && initial !== undefined) remaining.left -= initial - limit.left;
  return applySplices(source, edits);
}
