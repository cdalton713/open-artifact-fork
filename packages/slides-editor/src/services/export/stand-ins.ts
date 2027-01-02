/**
 * The fonts of a deck that its slides name but do not draw with here: behind a
 * font this computer has itself, the next one of the list stays unused. A file
 * that is a drawing already has no use for them; a page opened elsewhere may.
 */

import { faceOrigin, familyList, isOfficeFont, typedMarkerSigns, type DeckFace, type Run, type Slide, type SlideNode, type StyleMap } from '@openartifactsai/slides-core';
import { faceNamed } from '../../lib/fonts.ts';
import { officeFontName } from './css.ts';

/** Words, and the fonts they are set in. */
interface SetWords {
  stack: string;
  text: string;
}

type Span = readonly [number, number];

const LATIN: readonly Span[] = [[0, 0xff], [0x2013, 0x2014], [0x2018, 0x201a], [0x201c, 0x201e], [0x2020, 0x2022], [0x2026, 0x2026], [0x20ac, 0x20ac], [0x2122, 0x2122]];
const EAST_ASIAN: readonly Span[] = [[0, 0xff], [0x2013, 0x2026], [0x3000, 0x30ff], [0x4e00, 0x9fff], [0xac00, 0xd7a3], [0xff00, 0xffef]];

const writtenWith = (text: string, spans: readonly Span[]): boolean =>
  [...text].every((sign) => spans.some(([from, to]) => sign.codePointAt(0)! >= from && sign.codePointAt(0)! <= to));

/** The ending of the Noto fonts that draw what an Office font does. */
const NOTO_ENDING: Readonly<Record<string, string>> = {
  'yu gothic': 'jp', 'yu mincho': 'jp', 'ms gothic': 'jp', 'ms mincho': 'jp', 'ms pgothic': 'jp', meiryo: 'jp',
  'malgun gothic': 'kr',
  'microsoft yahei': 'sc', simsun: 'sc',
  'microsoft jhenghei': 'tc',
};

/** Safari tells a page the width of these only, so it cannot be asked about any other. */
const TOLD_BY_SAFARI: ReadonlySet<string> = new Set(['arial', 'helvetica', 'helvetica neue', 'georgia', 'times new roman', 'verdana', 'trebuchet ms', 'courier new']);

/** Whether the first font alone draws `text`, given that it is installed. */
function drawsAlone(first: string, second: string, text: string): boolean {
  if (writtenWith(text, LATIN) || officeFontName(second).toLowerCase() === first) return true;
  const ending = NOTO_ENDING[first];
  return ending !== undefined && isOfficeFont(first) && /^noto s(?:ans|erif) /.test(second) && second.endsWith(` ${ending}`) && writtenWith(text, EAST_ASIAN);
}

function* setWords(node: SlideNode, above: string): Generator<SetWords> {
  const stackOf = (style: StyleMap | undefined, outer: string): string => style?.['font-family'] ?? outer;
  const own = stackOf(node.style, above);
  const signs = typedMarkerSigns(node);
  const words = function* (runs: readonly Run[], stack: string): Generator<SetWords> {
    for (const { text, marks } of runs) yield { stack: marks?.look?.['font-family'] ?? stack, text: text + signs };
  };
  const markers = function* (looks: readonly ({ font?: { face?: string } } | null)[] | undefined): Generator<SetWords> {
    for (const look of looks ?? []) if (look?.font?.face) yield { stack: `"${look.font.face}"`, text: signs };
  };
  switch (node.kind) {
    case 'text':
      yield* words(node.runs, own);
      yield* markers(node.lineLooks);
      break;
    case 'list':
      for (const item of node.items) yield* words(item.runs, stackOf(node.levels?.[item.level ?? 0], own));
      yield* markers(node.lineLooks);
      break;
    case 'textbox':
      for (const block of node.blocks) yield* setWords(block, own);
      yield* markers(node.lineLooks);
      break;
    case 'box':
      for (const child of node.children) yield* setWords(child, own);
      break;
    case 'shape':
      if (node.label) yield* setWords(node.label, own);
      break;
    case 'table':
      for (const row of node.rows) {
        for (const cell of row.cells) {
          yield* words(cell.runs, stackOf(cell.style, stackOf(row.style, own)));
          yield* markers(cell.lineLooks);
        }
      }
      break;
    case 'chart':
      yield { stack: own, text: JSON.stringify(node.chart) };
      break;
    default:
      break;
  }
}

/** Markup of its own, which may name any font. */
function* markups(node: SlideNode): Generator<string> {
  if (node.kind === 'svg') yield node.markup;
  else if (node.kind === 'embed') yield node.html;
  else if (node.kind === 'box') for (const child of node.children) yield* markups(child);
}

export interface FontsHere {
  /** Whether this computer has the font itself. */
  installed: (family: string) => boolean;
  /** Whether the page runs in Safari. */
  safari: boolean;
}

/** The deck's fonts, in lower case, that no text of `slides` is drawn with on this computer. */
export function idleStandIns(slides: readonly Slide[], faces: Readonly<Record<string, DeckFace>>, { installed, safari }: FontsHere): Set<string> {
  const brought = (family: string): boolean => {
    const face = faceNamed(faces, family);
    return face !== undefined && faceOrigin(face) !== 'none';
  };
  const draws = (family: string): boolean => !brought(family) && (!safari || TOLD_BY_SAFARI.has(family)) && installed(family);
  const [idle, needed] = [new Set<string>(), new Set<string>()];
  for (const slide of slides) {
    for (const node of slide.children) {
      for (const { stack, text } of setWords(node, slide.style['font-family'] ?? '')) {
        const [first, ...others] = familyList(stack).map((name) => name.toLowerCase());
        if (first === undefined) continue;
        needed.add(first);
        if (!text.trim() || !others.length) continue;
        const spared = drawsAlone(first, others[0]!, text) && draws(first);
        for (const other of others) (spared ? idle : needed).add(other);
      }
      for (const markup of markups(node)) {
        const written = markup.toLowerCase();
        for (const { family } of Object.values(faces)) if (written.includes(family.toLowerCase())) needed.add(family.toLowerCase());
      }
    }
  }
  return new Set([...idle].filter((family) => !needed.has(family)));
}
