/** A built-in layout the way the deck around it looks: its margins, background, colors and type. */

import {
  collapseSides, isPinned, matchTextStyle, paddingSides, pinnedRectOf, pinnedSpan, plainPx, restsOffSlide, SLIDE_HEIGHT, SLIDE_MARGIN,
  SLIDE_WIDTH, TEXT_DEFAULTS, TEXT_STYLES, type Slide, type SlideNode, type StyleMap, type TextNode, type TextStyleId, type TextTag,
} from '@openartifactsai/slides-core';
import { newTextColor, withReadableWords } from '../../lib/ink-colors.ts';
import { lookOf, textStyleKey, type TextLook } from '../../lib/text-styles.ts';

/* -------------------------------------------------------------------------- */
/* Place                                                                       */
/* -------------------------------------------------------------------------- */

/** Where a page's content starts, in px from its edges. */
interface PagePlace {
  top: number;
  left: number;
  right: number;
}

/** A length a page can have as its margin. */
const margin = (value: number | undefined): number | undefined => (value !== undefined && value > 0 && value <= 2 * SLIDE_MARGIN ? value : undefined);

/** The padding around a slide's content: the slide's own, or that of a box as large as the slide. */
function pagePadding(slide: Slide): [number, number, number, number] {
  const own = paddingSides(slide.style.padding);
  if (margin(own[0])) return own;
  const body = slide.children.find((node) => {
    const rect = node.kind === 'box' ? pinnedRectOf(node, { w: SLIDE_WIDTH, h: SLIDE_HEIGHT }) : null;
    return rect !== null && rect.x === 0 && rect.y === 0 && rect.w === SLIDE_WIDTH && rect.h === SLIDE_HEIGHT;
  });
  return body ? paddingSides(body.style.padding) : own;
}

function headingTag(node: SlideNode): TextTag | undefined {
  const text = node.kind === 'textbox' ? node.blocks[0] : node;
  return text?.kind === 'text' && text.tag !== 'p' ? text.tag : undefined;
}

/** The place the slide's topmost heading marks, when it is a second-level one pinned within the margins a page can have. */
function headingPlace(slide: Slide): PagePlace | undefined {
  const headings = slide.children.flatMap((node) => {
    const top = isPinned(node) ? plainPx(node.style.top) : undefined;
    return top === undefined || !headingTag(node) || restsOffSlide(node) ? [] : [{ node, top }];
  });
  const [first] = headings.sort((a, b) => a.top - b.top);
  const top = margin(first?.top);
  if (!first || !top || headingTag(first.node) !== 'h2') return undefined;
  const { style } = first.node;
  const near = margin(plainPx(style.left));
  const far = margin(plainPx(style.right));
  const width = pinnedSpan(style, 'x', SLIDE_WIDTH).size ?? 0;
  if (near) return { top, left: near, right: margin(SLIDE_WIDTH - near - width) ?? near };
  if (far && style.left === undefined) return { top, left: margin(SLIDE_WIDTH - far - width) ?? far, right: far };
  return undefined;
}

/** Where the content of the page after `slides` starts, going by the last of them, then by the nearest one with margins. */
function pagePlace(slides: readonly Slide[]): PagePlace | undefined {
  const last = slides.at(-1);
  if (!last) return undefined;
  const heading = margin(pagePadding(last)[0]) ? undefined : headingPlace(last);
  if (heading) return heading;
  const [top, right, , left] = slides.map(pagePadding).findLast(([above]) => margin(above)) ?? [];
  return top === undefined ? undefined : { top, left: margin(left) ?? SLIDE_MARGIN, right: margin(right) ?? SLIDE_MARGIN };
}

/** `node` and what is in it with their widths times `factor`. */
function widened(node: SlideNode, factor: number): SlideNode {
  const style = { ...node.style };
  for (const key of ['width', 'max-width'] as const) {
    const width = plainPx(style[key]);
    if (width !== undefined) style[key] = `${Math.round(width * factor)}px`;
  }
  return node.kind === 'box' ? { ...node, style, children: node.children.map((child) => widened(child, factor)) } : { ...node, style };
}

/** The layout with its content where the deck's pages have theirs. What it centers stays in the middle. */
function placed(layout: Slide, { top, left, right }: PagePlace): Slide {
  const { style } = layout;
  if (style['align-items'] === 'center') return layout;
  const [above, , below] = paddingSides(style.padding);
  const start = style['justify-content'] === 'center' ? above : top;
  const factor = (SLIDE_WIDTH - left - right) / (SLIDE_WIDTH - 2 * SLIDE_MARGIN);
  return {
    ...layout,
    style: { ...style, padding: collapseSides([`${start}px`, `${right}px`, `${below}px`, `${left}px`]) },
    children: layout.children.map((node) => widened(node, factor)),
  };
}

/* -------------------------------------------------------------------------- */
/* Type                                                                        */
/* -------------------------------------------------------------------------- */

/** How the deck sets its text in one role. */
interface Type extends TextLook {
  /** The whole `font-family` ('' for the default). */
  stack: string;
}

/** The headings and the running text, each from its largest role down. */
const LADDERS: readonly (readonly TextStyleId[])[] = [
  ['display', 'h1', 'h2', 'h3'],
  ['lead', 'body', 'caption', 'eyebrow'],
];

/** The roles whose type stands in for a missing one's: the nearest on its ladder, of two as near the larger. An eyebrow's stands in for none, and body text goes by what the deck has most of. */
function standIns(role: TextStyleId): TextStyleId[] {
  const ladder = LADDERS.find((roles) => roles.includes(role));
  if (!ladder || role === 'body') return [];
  const away = (other: TextStyleId): number => Math.abs(ladder.indexOf(other) - ladder.indexOf(role));
  return ladder.filter((other) => other !== role && other !== 'eyebrow').sort((a, b) => away(a) - away(b));
}

const isHeading = (role: TextStyleId): boolean => TEXT_STYLES[role].tag !== 'p';
const isEmphasized = (type: TextLook): boolean => type.fontWeight >= 600 || type.textTransform === 'uppercase' || type.letterSpacing > 0;

/** Every paragraph and list of the slide with the `font-family` it is set in, a list as a paragraph. */
function* textIn(nodes: readonly SlideNode[], inherited: string): Generator<{ text: TextNode; stack: string }> {
  for (const node of nodes) {
    const stack = node.style['font-family'] || inherited;
    if (node.kind === 'box') yield* textIn(node.children, stack);
    else if (node.kind === 'text') yield { text: node, stack };
    else if (node.kind === 'list') yield { text: { kind: 'text', tag: 'p', runs: [], style: node.style }, stack };
    else if (node.kind === 'textbox') yield* textIn(node.blocks.map((block) => ({ ...block, style: { ...node.style, ...block.style } })), stack);
  }
}

type DeckType = (role: TextStyleId) => { type: Type; worn?: TextStyleId } | undefined;

/** What each role is set in across the deck: the type most of its text has, or one made from the nearest role's. */
function deckType(slides: readonly Slide[]): DeckType {
  const found = new Map<string, Type & { count: number }>();
  for (const slide of slides) {
    for (const { text, stack } of textIn(slide.children, slide.style['font-family'] ?? '')) {
      const type = { ...lookOf(text, stack), stack };
      const key = textStyleKey(type);
      const had = found.get(key);
      if (had) had.count++;
      else found.set(key, { ...type, count: 1 });
    }
  }
  const byUse = [...found.values()].sort((a, b) => b.count - a.count || b.fontSize - a.fontSize);
  const of = (role: TextStyleId): Type | undefined => byUse.find((type) => type.role === role) ?? (role === 'display' ? byUse.find((type) => type.role === 'h1') : undefined);
  const plain = of('body') ?? byUse.find(({ role }) => role === 'lead' || role === 'caption') ?? of('eyebrow') ?? byUse[0];

  return (role) => {
    if (!plain) return undefined;
    const own = of(role);
    if (own) return { type: own, worn: role };
    const near = standIns(role).map(of).find((type) => type !== undefined);
    const base = near ?? plain;
    const preset = TEXT_STYLES[role];
    const keepsFace = isHeading(role) && near !== undefined;
    if (!isHeading(role) && !isHeading(base.role) && (role === 'eyebrow' || (base.role !== 'eyebrow' && !isEmphasized(base)))) return { type: base, worn: base.role };
    return {
      type: {
        ...base,
        role,
        fontSize: Math.min(400, Math.max(8, Math.round((preset.fontSize * base.fontSize) / TEXT_STYLES[base.role].fontSize))),
        fontWeight: keepsFace ? base.fontWeight : preset.fontWeight,
        italic: keepsFace && base.italic,
        lineHeight: preset.lineHeight,
        letterSpacing: 0,
        textTransform: 'none',
      },
    };
  };
}

const TYPE_KEYS = ['font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-transform'] as const;

type TypeSize = Pick<TextLook, 'fontSize' | 'fontWeight' | 'lineHeight'>;
/** What a table is set in when it says nothing. */
const TABLE_TYPE: TypeSize = { fontSize: 32, fontWeight: 400, lineHeight: 1.2 };

/** `style` set in `type`, saying only what differs from what the element has anyway: `base`, in the font of the page. */
function setIn(style: StyleMap, type: Type, base: TypeSize, page: string): StyleMap {
  const next = { ...style };
  for (const key of TYPE_KEYS) delete next[key];
  if (type.stack && type.stack !== page) next['font-family'] = type.stack;
  if (type.fontSize !== base.fontSize) next['font-size'] = `${type.fontSize}px`;
  if (type.fontWeight !== base.fontWeight) next['font-weight'] = String(type.fontWeight);
  if (type.italic) next['font-style'] = 'italic';
  if (type.lineHeight !== base.lineHeight) next['line-height'] = String(type.lineHeight);
  if (type.letterSpacing) next['letter-spacing'] = `${type.letterSpacing}px`;
  if (type.textTransform !== 'none') next['text-transform'] = type.textTransform;
  return next;
}

/* -------------------------------------------------------------------------- */
/* The layout                                                                  */
/* -------------------------------------------------------------------------- */

/** An empty slide on the background of `current`, with words that show on it. */
function emptyLike(current: Slide, layout: Slide): Slide {
  const { background: _background, color: _color, 'font-family': _family, ...style } = layout.style;
  const { background, color, 'font-family': family } = current.style;
  const page: Slide = { ...layout, style: { ...style, ...(background ? { background } : {}), ...(color ? { color } : {}), ...(family ? { 'font-family': family } : {}) }, children: [] };
  return withReadableWords(page, current);
}

/**
 * `layout` in the look of the deck, as the slide after `current`: on its background, with content where the slides up
 * to it have theirs, text in the deck's type and in colors its words have on that background. `slides` is the deck in
 * order.
 */
export function layoutInDeckLook(layout: Slide, current: Slide | undefined, slides: readonly Slide[]): Slide {
  if (!current) return layout;
  const place = pagePlace(slides.slice(0, slides.indexOf(current) + 1));
  const base = place ? placed(layout, place) : layout;
  const page = emptyLike(current, base);
  const deck = [current, ...slides.filter((slide) => slide !== current)];
  const typeOf = deckType(slides);
  const family = page.style['font-family'] ?? '';

  const colored = (style: StyleMap, role: TextStyleId, worn: TextStyleId | undefined): StyleMap => {
    const { color: _color, ...rest } = style;
    const color = newTextColor(page, deck, { style: worn, role: isHeading(role) ? 'heading' : role === 'eyebrow' ? 'label' : 'body' });
    return color === undefined ? rest : { ...rest, color };
  };
  /** A lead as large as a heading of the deck is set as body text. */
  const leadOrBody = (listed: boolean): TextStyleId => {
    const lead = typeOf('lead')?.type;
    const heading = lead && typeOf(listed || isEmphasized(lead) ? 'h2' : 'display')?.type;
    return lead && heading && lead.fontSize >= heading.fontSize ? 'body' : 'lead';
  };
  const styled = (style: StyleMap, tag: TextTag, listed: boolean): StyleMap => {
    const own = matchTextStyle(tag, style) ?? (tag === 'p' ? 'body' : tag);
    const found = typeOf(own === 'lead' ? leadOrBody(listed) : own);
    return colored(found ? setIn(style, found.type, TEXT_DEFAULTS[tag], family) : style, own, found?.worn);
  };
  const restyled = (node: SlideNode): SlideNode => {
    if (node.kind === 'box') return { ...node, children: node.children.map(restyled) };
    if (node.kind === 'text') return { ...node, style: styled(node.style, node.tag, false) };
    if (node.kind === 'list') return { ...node, style: styled(node.style, 'p', true) };
    if (node.kind !== 'table' && node.kind !== 'chart') return node;
    const body = typeOf('body');
    if (node.kind === 'table') return { ...node, style: colored(body ? setIn(node.style, body.type, TABLE_TYPE, family) : node.style, 'body', body?.worn) };
    const { 'font-family': _family, ...style } = node.style;
    const stack = body?.type.stack;
    return { ...node, style: colored(stack && stack !== family ? { ...style, 'font-family': stack } : style, 'body', body?.worn) };
  };
  return {
    ...page,
    ...(current.dir ? { dir: current.dir } : {}),
    ...(current.lang !== undefined ? { lang: current.lang } : {}),
    children: base.children.map(restyled),
  };
}
