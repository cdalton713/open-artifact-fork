/**
 * Replacing selected elements with pasted markup: words go into the text a selection holds, a picture into its
 * `<img>` or picture slot, and anything else takes the element's place and keeps its placement. Works on the
 * template and on what the artboard measured; the result is one new piece of markup per replaced element.
 */

import {
  applySplices,
  attributeValue,
  elementChildren,
  escapeAttribute,
  hasHoles,
  hasTextHoles,
  isTextEditable,
  parseStyle,
  parseTemplate,
  serializeStyle,
  styleMap,
  textContent,
  VOID_ELEMENTS,
  type HtmlElement,
  type HtmlNode,
  type TemplateModel,
} from '@openartifactsai/dc';
import { pastedImageAlt } from './replace-picture.ts';
import { replaceGrid } from './paste-table.ts';
import { isElementLocked, lockMark } from './locks.ts';
import { fillableSlotOf, slotPictureHtml, type SlotBox, type SlotLook } from './picture-slot.ts';

/** What the artboard measured of an element. */
export interface Drawn {
  computed: Record<string, string>;
  width: number;
  height: number;
  /** The file's own size, for a picture that has loaded. */
  natural?: { width: number; height: number };
}

export interface Replacement {
  element: HtmlElement;
  html: string;
}

export interface ReplaceRequest {
  model: TemplateModel;
  tids: readonly number[];
  markup: string;
  drawn?: (element: HtmlElement) => Drawn | null;
  slot?: (element: HtmlElement) => { box: SlotBox | null; look: SlotLook };
}

const UNPASTABLE = new Set(['helmet', 'script', 'style', 'link', 'noscript', 'template', 'col', 'colgroup']);
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'template', 'noscript']);
const REPLACED = new Set(['img', 'svg', 'video', 'canvas', 'iframe']);
const FORMATTING = new Set(['a', 'b', 'strong', 'i', 'em', 'u', 's', 'span', 'mark', 'code', 'small']);
const INLINE_TAGS = new Set([...FORMATTING, 'br', 'img', 'sub', 'sup', 'time', 'q', 'cite', 'abbr', 'kbd', 'button']);
const CODE_DRIVEN = new Set(['sc-for', 'sc-if', 'dc-import', 'x-import']);
const GENERIC_ALT = new Set(['pasted image', 'dropped image', 'image']);

const ancestors = (element: HtmlElement): HtmlElement[] => {
  const out: HtmlElement[] = [];
  for (let up = element.parent; up; up = up.parent) out.push(up);
  return out;
};
const below = (element: HtmlElement): HtmlElement[] => elementChildren(element).flatMap((child) => [child, ...below(child)]);
const repeated = (element: HtmlElement): boolean => CODE_DRIVEN.has(element.tag) || ancestors(element).some((up) => up.tag === 'sc-for');
const inRawText = (element: HtmlElement): boolean => [element, ...ancestors(element)].some((each) => RAW_TEXT.has(each.tag));
const meaningful = (node: HtmlNode): boolean => node.type === 'element' || (node.type === 'text' && node.value.trim() !== '');
const styleOfElement = (element: HtmlElement): Record<string, string> => styleMap(attributeValue(element, 'style') ?? '');

/** The selected elements a replacement acts on: outermost only, a drawing as a whole. */
export function replaceRoots(model: TemplateModel, tids: readonly number[]): HtmlElement[] {
  const picked = tids.flatMap((tid) => {
    const element = model.elements[tid];
    if (!element) return [];
    return [ancestors(element).findLast((up) => up.tag === 'svg') ?? element];
  });
  const set = new Set(picked);
  return [...set].filter((element) => !ancestors(element).some((up) => set.has(up)));
}

/** Whether a selection holds words that can be typed, so ⇧⌘R means align right there. */
export function holdsWords(model: TemplateModel, tids: readonly number[]): boolean {
  const roots = tids.flatMap((tid) => model.elements[tid] ?? []);
  if (!roots.length || roots.some(repeated)) return false;
  const words = (element: HtmlElement): boolean =>
    element.tag !== 'table' &&
    element.tag !== 'svg' &&
    !inRawText(element) &&
    ((isTextEditable(element) && textContent(element).trim() !== '') || elementChildren(element).some(words));
  return roots.some(words);
}

/** The one element at or under `root` that matches, or `null` when there is none or more than one. */
function sole(root: HtmlElement, matches: (element: HtmlElement) => boolean): HtmlElement | null {
  const found = (element: HtmlElement): HtmlElement[] => (matches(element) ? [element] : elementChildren(element).flatMap(found));
  const all = found(root);
  return all.length === 1 ? all[0]! : null;
}

/** The label of a link or button that is otherwise icons. */
function soleLabel(element: HtmlElement): Extract<HtmlNode, { type: 'text' }> | null {
  if (element.tag !== 'a' && element.tag !== 'button') return null;
  if (inRawText(element) || [element, ...ancestors(element)].some((each) => each.tag === 'svg')) return null;
  const content = element.children.filter((node) => meaningful(node) && !(node.type === 'element' && REPLACED.has(node.tag)));
  return content.length === 1 && content[0]!.type === 'text' ? content[0]! : null;
}

function takesWords(element: HtmlElement): boolean {
  if (REPLACED.has(element.tag) || element.tag === 'table' || inRawText(element)) return false;
  if ((element.tag === 'td' || element.tag === 'th') && !element.children.some(meaningful)) return true;
  return (isTextEditable(element) && textContent(element).trim() !== '') || soleLabel(element) !== null;
}

const paints = (style: Record<string, string>): boolean =>
  Object.entries(style).some(([property, value]) => /^(background(-color|-image)?|border(-(top|right|bottom|left))?(-width|-style)?|box-shadow)$/.test(property) && !/^(none|0(px)?|transparent)$/.test(value));

/** Whether the artboard shows a box around this element: a fill, a border or a shadow. */
function paintedBox(computed: Record<string, string>): boolean {
  const clear = (color: string | undefined) => !color || color === 'transparent' || /,\s*0\)$/.test(color);
  if (!clear(computed['background-color'])) return true;
  if ((computed['background-image'] ?? 'none') !== 'none') return true;
  if (['top', 'right', 'bottom', 'left'].some((side) => parseFloat(computed[`border-${side}-width`] ?? '0') > 0 && computed[`border-${side}-style`] !== 'none')) return true;
  return (computed['box-shadow'] ?? 'none') !== 'none';
}

/* ----------------------------- what was pasted ---------------------------- */

interface Pasted {
  model: TemplateModel;
  /** The one element that takes a place (several pieces wrapped together). */
  element: HtmlElement;
  /** The pieces words are taken from. */
  blocks: HtmlElement[];
}

function readPasted(markup: string): Pasted | null {
  let model = parseTemplate(markup.trim());
  const dropped = model.elements.filter((element) => UNPASTABLE.has(element.tag) && !ancestors(element).some((up) =>
    UNPASTABLE.has(up.tag) || (up.tag === 'table' && ['caption', 'col', 'colgroup'].includes(element.tag)),
  ));
  if (dropped.length) model = parseTemplate(applySplices(model.text, dropped.map(({ start, end }) => ({ start, end, text: '' }))).trim());
  let tops = elementChildren(model.nodes);
  const loose = model.nodes.some((node) => node.type === 'text' && node.value.trim() !== '');
  let blocks = tops;
  if (loose || tops.length > 1) {
    const inline = tops.every((element) => INLINE_TAGS.has(element.tag));
    const tag = inline ? 'span' : 'div';
    model = parseTemplate(`<${tag}>${model.text}</${tag}>`);
    tops = elementChildren(model.nodes);
    blocks = inline ? tops : elementChildren(tops[0]!);
    if (!inline && loose) blocks = tops;
  }
  const element = tops[0];
  if (!element || (element.tag === 'img' && !attributeValue(element, 'src'))) return null;
  return { model, element, blocks };
}

const plainWords = (element: HtmlElement): boolean =>
  isTextEditable(element) && textContent(element).trim() !== '' && !inRawText(element) && element.tag !== 'svg' && !below(element).some((each) => RAW_TEXT.has(each.tag) || each.tag === 'svg') && !paints(styleOfElement(element));

/* -------------------------------- writing --------------------------------- */

/** The start tag of an element with some attributes changed (`null` removes one). */
function startTag(element: HtmlElement, changes: Record<string, string | null> = {}): string {
  const left = new Map(Object.entries(changes));
  let out = `<${element.rawTag}`;
  const write = (name: string, value: string | null) => {
    out += value === null ? ` ${name}` : ` ${name}="${escapeAttribute(value)}"`;
  };
  for (const attr of element.attrs) {
    const key = attr.name.toLowerCase();
    if (!left.has(key)) write(attr.name, attr.value);
    else {
      const next = left.get(key)!;
      left.delete(key);
      if (next !== null) write(attr.name, next);
    }
  }
  for (const [name, value] of left) if (value !== null) write(name, value);
  return `${out}>`;
}

const sourceOf = (model: TemplateModel, node: HtmlNode): string => model.text.slice(node.start, node.end);
const wrap = (element: HtmlElement, tag: string, inner: string): string => (VOID_ELEMENTS.has(element.tag) ? tag : `${tag}${inner}</${element.rawTag}>`);
const outer = (model: TemplateModel, element: HtmlElement, changes: Record<string, string | null>): string =>
  wrap(element, startTag(element, changes), model.text.slice(element.openEnd, element.closeStart < 0 ? element.openEnd : element.closeStart));

/** The chain of formatting elements that each hold all of their parent's content. */
function shells(element: HtmlElement): HtmlElement[] {
  const out: HtmlElement[] = [];
  for (let at = element; ; ) {
    const content = at.children.filter(meaningful);
    const only = content.length === 1 && content[0]!.type === 'element' ? content[0]! : null;
    if (!only || !FORMATTING.has(only.tag) || only.closeStart < 0) return out;
    out.push(only);
    at = only;
  }
}

/** `target` with the pasted words in it, keeping its own tag, attributes and formatting. */
function withWords(model: TemplateModel, target: HtmlElement, pasted: Pasted): string {
  const chain = shells(target);
  const ownTags = new Set([target, ...chain].map((element) => element.tag));
  const linked = [target, ...chain].find((element) => element.tag === 'a' || element.tag === 'button');
  const hrefs: string[] = [];
  const write = (node: HtmlNode): string => {
    if (node.type !== 'element') return sourceOf(pasted.model, node);
    const inner = node.children.map(write).join('');
    if (node.tag === 'a') {
      const href = attributeValue(node, 'href');
      if (href !== undefined) hrefs.push(href);
      if (linked || href === undefined) return inner;
      const kept = ['target', 'rel'].flatMap((name) => {
        const value = attributeValue(node, name);
        return value === undefined ? [] : [` ${name}="${escapeAttribute(value)}"`];
      });
      return `<a href="${escapeAttribute(href)}"${kept.join('')} style="color: inherit">${inner}</a>`;
    }
    if (node.tag === 'span' || ownTags.has(node.tag)) return inner;
    return wrap(node, sourceOf(pasted.model, node).slice(0, node.openEnd - node.start), inner);
  };
  // A block's own tag is the paragraph it stood in; an inline piece is formatting to keep.
  const words = pasted.blocks.map((block) => (FORMATTING.has(block.tag) && block.tag !== 'span' ? write(block) : block.children.map(write).join(''))).join('<br>');
  const href = linked && hrefs.length === 1 ? hrefs[0]! : null;
  const tagOf = (element: HtmlElement) => (href !== null && element === linked && element.tag === 'a' ? startTag(element, { href }) : model.text.slice(element.start, element.openEnd));

  const label = soleLabel(target);
  if (label) {
    const written = sourceOf(model, label);
    const lead = written.slice(0, written.length - written.trimStart().length);
    const tail = written.slice(written.trimEnd().length);
    return `${tagOf(target)}${model.text.slice(target.openEnd, label.start)}${lead}${words}${tail}${model.text.slice(label.end, target.closeStart)}</${target.rawTag}>`;
  }
  const content = chain.reduceRight((inner, element) => wrap(element, tagOf(element), inner), words);
  return wrap(target, tagOf(target), content);
}

const styleText = (element: HtmlElement, patch: Record<string, string | null>): string | null => {
  const declarations = parseStyle(attributeValue(element, 'style') ?? '').filter((each) => !(each.property in patch));
  for (const [property, value] of Object.entries(patch)) if (value !== null) declarations.push({ property, value, important: false });
  return serializeStyle(declarations) || null;
};

/** `target`, an `<img>`, showing the pasted picture in the same frame. */
function withPhoto(model: TemplateModel, target: HtmlElement, picture: HtmlElement, drawn: Drawn | null): string {
  const own = styleOfElement(target);
  const auto = (side: 'width' | 'height') => (own[side] !== undefined ? own[side] === 'auto' : attributeValue(target, side) === undefined);
  const cropped = own['object-view-box'] !== undefined;
  const natural = drawn?.natural;
  const shown = drawn && natural && [drawn.width, drawn.height, natural.width, natural.height].every((value) => value > 0) ? drawn : null;
  const patch: Record<string, string | null> = {};
  if (cropped) Object.assign(patch, { 'object-view-box': null, 'object-position': null });
  if (shown) {
    const { computed } = shown;
    if (auto('width') && auto('height')) patch['width'] = `${Math.round(shown.width)}px`;
    // A side left to the old file's shape keeps that shape, whatever the new file's is.
    const keepsShape = (auto('width') || auto('height')) && /^(auto|$)/.test(computed['aspect-ratio'] ?? '') && Math.abs(shown.height - (shown.width * natural!.height) / natural!.width) < 1;
    if (keepsShape) patch['aspect-ratio'] = `${natural!.width} / ${natural!.height}`;
    if (keepsShape || (cropped ? 'fill' : (computed['object-fit'] || own['object-fit'] || 'fill')) === 'fill') {
      patch['object-fit'] = paintedBox(computed) || /[1-9]/.test(computed['border-top-left-radius'] ?? '') ? 'cover' : 'contain';
    }
  }
  const alt = pastedImageAlt(attributeValue(picture, 'alt'));
  const current = attributeValue(target, 'alt');
  return outer(model, target, {
    src: attributeValue(picture, 'src')!,
    ...(!shown || auto('height') ? { height: null } : {}),
    srcset: attributeValue(picture, 'srcset') ?? null,
    ...(alt ? { alt } : current !== undefined && GENERIC_ALT.has(current.trim().toLowerCase()) ? { alt: null } : {}),
    ...(Object.keys(patch).length ? { style: styleText(target, patch) } : {}),
  });
}

/** `target`, an `<img>`, showing the file at `src` in the same frame. */
export function replacedImage(model: TemplateModel, target: HtmlElement, src: string, drawn: Drawn | null): string {
  return withPhoto(model, target, parseTemplate(`<img src="${escapeAttribute(src)}">`).elements[0]!, drawn);
}

/* ---------------------------- whole elements ------------------------------ */

const PLACEMENT = /^(position|inset|top|right|bottom|left|margin(-.+)?|z-index|order|float|flex|flex-(grow|shrink|basis)|(align|justify|place)-self|grid-(area|row|column)(-.+)?|transform(-origin)?|translate|rotate)$/;
const SIZING = /^((min|max)-)?(width|height)$|^aspect-ratio$/;
const SIDES = ['top', 'right', 'bottom', 'left'] as const;

const pixels = (value: string | undefined): number | null => {
  const match = /^(-?\d*\.?\d+)(px)?$/.exec(value?.trim() ?? '');
  return match ? Number(match[1]) : null;
};

/** The pasted element's own width and height in px, when it states both. */
function statedSize(element: HtmlElement, style: Record<string, string>): { width: number; height: number } | null {
  const side = (name: 'width' | 'height') => (style[name] !== undefined ? (style[name].endsWith('px') ? pixels(style[name]) : null) : pixels(attributeValue(element, name)));
  const width = side('width');
  const height = side('height');
  return width && height ? { width, height } : null;
}

/** The pasted element as it stands in `outgoing`'s place: that element's placement, with its own look. */
export function placedMarkup(incomingModel: TemplateModel, incoming: HtmlElement, outgoing: HtmlElement, drawn: Drawn | null): string {
  const before = styleOfElement(outgoing);
  const after = styleOfElement(incoming);
  const computed = drawn?.computed ?? {};
  const position = computed['position'] ?? before['position'] ?? 'static';
  const floating = position === 'absolute' || position === 'fixed';
  const replaced = REPLACED.has(incoming.tag);

  const carried: Record<string, string> = {};
  for (const [property, value] of Object.entries(before)) {
    if (property === 'position' && value === 'static') continue;
    if (PLACEMENT.test(property) || property.startsWith('animation')) carried[property] = value;
  }
  for (const side of SIDES) {
    const margin = `margin-${side}`;
    if (before['margin'] === undefined && before[margin] === undefined && pixels(computed[margin])) carried[margin] = computed[margin]!;
  }
  if (carried['z-index'] === undefined && computed['z-index'] && computed['z-index'] !== 'auto') carried['z-index'] = computed['z-index'];
  // Out of the flow with no position of its own to carry: it stays where it was measured.
  if (floating && before['position'] === undefined) {
    carried['position'] = 'absolute';
    for (const side of ['left', 'top'] as const) carried[side] = before[side] ?? `${parseFloat(computed[side] ?? '') || 0}px`;
  }

  const sizing: Record<string, string> = {};
  const display = computed['display'] ?? before['display'] ?? 'block';
  const ownDisplay = after['display'] ?? (incoming.tag === 'span' || incoming.tag === 'a' || incoming.tag === 'button' ? 'inline' : '');
  const inline = !replaced && after['width'] === undefined && ownDisplay.startsWith('inline');
  const stated = statedSize(incoming, after);
  const box = drawn && drawn.width > 0 && drawn.height > 0 ? drawn : null;

  const fit = box && stated && !replaced && !incoming.children.some(meaningful) ? Math.min(box.width / stated.width, box.height / stated.height) : NaN;
  const scale = Number.isFinite(fit) ? fit : NaN;
  const scaled = scale > 0;
  /** The properties the old element's size speaks for, in place of the newcomer's own. */
  const sizes = (property: string) => !inline && SIZING.test(property) && (/width$/.test(property) || replaced || scaled);
  if (!scaled) for (const [property, value] of Object.entries(before)) if (sizes(property)) sizing[property] = value;

  if (scaled) {
    const size = { width: Math.round(stated!.width * scale), height: Math.round(stated!.height * scale) };
    sizing['width'] = `${size.width}px`;
    sizing['height'] = `${size.height}px`;
    const left = pixels(carried['left'] ?? before['left']);
    const top = pixels(carried['top'] ?? before['top']);
    if (floating && left !== null && left >= 0) carried['left'] = `${Math.round(left + (box!.width - size.width) / 2)}px`;
    if (floating && top !== null && top >= 0) carried['top'] = `${Math.round(top + (box!.height - size.height) / 2)}px`;
  } else if (box && !inline) {
    const hugs = display.startsWith('inline') || (computed['float'] ?? before['float'] ?? 'none') !== 'none';
    if (before['width'] === undefined && (replaced || floating || hugs)) sizing['width'] = floating || hugs ? `${Math.round(box.width)}px` : '100%';
    if (replaced && before['height'] === undefined && before['aspect-ratio'] === undefined) sizing['height'] = `${Math.round(box.height)}px`;
  }

  if (replaced) {
    const inLine = display.startsWith('inline') && (display !== 'inline' || REPLACED.has(outgoing.tag) || !elementChildren(outgoing).length);
    sizing['display'] = inLine ? 'inline-block' : 'block';
    sizing['min-width'] ??= '0';
    if (inLine) sizing['vertical-align'] = /^[\w.%-]+$/.test(computed['vertical-align'] ?? '') ? computed['vertical-align']! : (before['vertical-align'] ?? 'baseline');
  }
  if (incoming.tag === 'img') {
    sizing['object-fit'] = paintedBox(computed) ? 'cover' : 'contain';
    const rounds = (property: string) => property === 'border-radius' || (property.startsWith('border-') && property.endsWith('-radius'));
    for (const [property, value] of Object.entries(before)) if (rounds(property)) sizing[property] = value;
    if (before['border-radius'] === undefined && pixels(computed['border-top-left-radius'])) sizing['border-radius'] ??= computed['border-top-left-radius']!;
  }

  const kept = Object.entries(after).filter(([property]) => !PLACEMENT.test(property) && !sizes(property) && !(incoming.tag === 'img' && property.startsWith('object-')));
  // A positioned element keeps containing its own children once it sits in the flow.
  if (['absolute', 'fixed', 'relative'].includes(after['position'] ?? '') && !carried['position']) carried['position'] = 'relative';
  const style = Object.entries({ ...Object.fromEntries(kept), ...carried, ...sizing })
    .map(([property, value]) => `${property}: ${value}`)
    .join('; ');
  const id = attributeValue(outgoing, 'id');
  return outer(incomingModel, incoming, { style: style || null, ...(id !== undefined ? { id } : {}) });
}

const BLOCK_TAGS = new Set(['address', 'article', 'aside', 'blockquote', 'div', 'dl', 'fieldset', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul']);
const ROWS: Record<string, readonly string[]> = {
  table: ['caption', 'thead', 'tbody', 'tfoot', 'tr'],
  thead: ['tr'],
  tbody: ['tr'],
  tfoot: ['tr'],
  tr: ['td', 'th'],
  ul: ['li'],
  ol: ['li'],
  menu: ['li'],
  select: ['option', 'optgroup'],
};
const PART_TAGS = new Set(['li', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'option', 'optgroup']);

/** Whether a `child` written inside `parent` stays there when the page is read. */
function staysIn(parent: HtmlElement | null, child: string): boolean {
  if (!parent) return !PART_TAGS.has(child);
  const allowed = ROWS[parent.tag];
  if (allowed) return allowed.includes(child);
  if (PART_TAGS.has(child)) return false;
  const chain = [parent, ...ancestors(parent)];
  if ((child === 'a' || child === 'button') && chain.some((each) => each.tag === child)) return false;
  return !(BLOCK_TAGS.has(child) && chain.some((each) => each.tag === 'p' || /^h[1-6]$/.test(each.tag)));
}

/* ---------------------------------- plan ---------------------------------- */

const lockedAround = (element: HtmlElement): boolean => isElementLocked(element) || below(element).some((each) => lockMark(each) === 'locked');

/** One new piece of markup per replaced element, or `null` when any of them can't take the paste. */
export function planReplacement({ model, tids, markup, drawn = () => null, slot }: ReplaceRequest): Replacement[] | null {
  const roots = replaceRoots(model, tids);
  const pasted = readPasted(markup);
  if (!roots.length || !pasted) return null;
  const { element } = pasted;
  const photo = element.tag === 'img' && pasted.blocks.length === 1;
  const words = !photo && pasted.blocks.length > 0 && pasted.blocks.every(plainWords);
  const out: Replacement[] = [];
  for (const root of roots) {
    if (repeated(root) || root.tag === 'helmet' || isElementLocked(root)) return null;
    if (photo && slot && fillableSlotOf(root) === root) {
      const { box, look } = slot(root);
      const alt = pastedImageAlt(attributeValue(element, 'alt'));
      out.push({ element: root, html: slotPictureHtml(root, { src: attributeValue(element, 'src')!, ...(alt ? { alt } : {}) }, box, look) });
      continue;
    }
    if (element.tag === 'table' && pasted.blocks.length === 1) {
      const table = sole(root, (node) => node.tag === 'table');
      if (table && !repeated(table) && !lockedAround(table) && !ancestors(table).some(isElementLocked)) {
        const html = replaceGrid(model, table, element, {
          computed: node => drawn(node)?.computed,
          fill: (target, content) => withWords(model, target, { ...pasted, blocks: [content] }),
          clearWidth: (cell) => startTag(cell, { style: styleText(cell, { width: null }) }),
        });
        if (html !== null) {
          out.push({ element: table, html });
          continue;
        }
      }
    }
    const inner = photo ? sole(root, (each) => each.tag === 'img') : words ? sole(root, takesWords) : null;
    if (inner) {
      if (repeated(inner) || lockedAround(inner) || ancestors(inner).some((up) => isElementLocked(up))) return null;
      if (photo) {
        if (hasHoles(attributeValue(inner, 'src') ?? '') || inner.parent?.tag === 'picture') return null;
        out.push({ element: inner, html: withPhoto(model, inner, element, drawn(inner)) });
      } else {
        if (hasTextHoles(inner)) return null;
        out.push({ element: inner, html: withWords(model, inner, pasted) });
      }
      continue;
    }
    const parent = root.parent;
    if (lockedAround(root) || ancestors(root).some((up) => up.tag === 'svg') || (parent && isElementLocked(parent)) || !staysIn(parent, element.tag)) return null;
    out.push({ element: root, html: placedMarkup(pasted.model, element, root, drawn(root)) });
  }
  return out;
}
