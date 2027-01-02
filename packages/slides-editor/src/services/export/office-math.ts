/** Writes an equation as Office Math, which PowerPoint shows and edits as an equation of its own. */

import { LONGEST_EQUATION, parseUnicodeMath, type MathNode } from '@openartifactsai/slides-core';

import { xml } from './xml-text.ts';

const NS_M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const NS_A14 = 'http://schemas.microsoft.com/office/drawing/2010/main';
const NS_MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
/** PowerPoint draws a dotted box in a place that has nothing in it. */
const NOTHING = '\u200b';

const el = (name: string, content: string): string => `<m:${name}>${content}</m:${name}>`;
const set = (name: string, value: string): string => `<m:${name} m:val="${xml(value)}"/>`;

/** The letter from Unicode's slanted alphabets that an equation has for a variable. */
function slanted(letter: string): string {
  if (letter === 'h') return '\u210e';
  const alphabets = [['A', 'Z', 0x1d434], ['a', 'z', 0x1d44e], ['\u03b1', '\u03c9', 0x1d6fc]] as const;
  const alphabet = letter.length === 1 ? alphabets.find(([first, last]) => letter >= first && letter <= last) : undefined;
  return alphabet ? String.fromCodePoint(alphabet[2] + letter.charCodeAt(0) - alphabet[0].charCodeAt(0)) : letter;
}

/** How the words of an equation look: the `<a:rPr>` of slanted letters and of upright ones. */
export interface EquationLook {
  slanted: string;
  upright: string;
}

class OfficeMathWriter {
  private readonly look: EquationLook;

  constructor(look: EquationLook) {
    this.look = look;
  }

  private run(text: string, style = ''): string {
    return el('r', (style && el('rPr', style)) + (style ? this.look.upright : this.look.slanted) + el('t', xml(text)));
  }

  /** The settings of a construct, last those of the signs it draws itself. */
  private settings(name: string, ...values: string[]): string {
    return el(`${name}Pr`, values.join('') + el('ctrlPr', this.look.slanted));
  }

  private place(name: string, node: MathNode | undefined): string {
    return el(name, (node && this.write(node)) || this.run(NOTHING));
  }

  private accent({ mark, body, below }: MathNode & { kind: 'accent' }): string {
    const side = set('pos', below ? 'bot' : 'top');
    if (mark === '\u00af' || mark === '\u2581') return el('bar', this.settings('bar', side) + this.place('e', body));
    if (mark === '\u23de' || mark === '\u23df') {
      return el('groupChr', this.settings('groupChr', set('chr', mark), side, set('vertJc', below ? 'top' : 'bot')) + this.place('e', body));
    }
    return el('acc', this.settings('acc', set('chr', mark)) + this.place('e', body));
  }

  private scripts({ base, sub, sup, stacked }: MathNode & { kind: 'script' }): string {
    if (stacked) {
      const lower = sub ? el('limLow', this.settings('limLow') + this.place('e', base) + this.place('lim', sub)) : this.write(base);
      return sup ? el('limUpp', this.settings('limUpp') + el('e', lower) + this.place('lim', sup)) : lower;
    }
    const name = `s${sub ? 'Sub' : ''}${sup ? 'Sup' : ''}`;
    return el(name, this.settings(name) + this.place('e', base) + (sub ? this.place('sub', sub) : '') + (sup ? this.place('sup', sup) : ''));
  }

  private matrix({ rows, cases }: MathNode & { kind: 'matrix' }): string {
    const count = Math.max(...rows.map((row) => row.length));
    const columns = el('mcs', el('mc', el('mcPr', set('count', String(count)) + set('mcJc', cases ? 'left' : 'center'))));
    const cells = (row: readonly MathNode[]): string => Array.from({ length: count }, (_, at) => this.place('e', row[at])).join('');
    return el('m', this.settings('m', set('plcHide', 'on'), columns) + rows.map((row) => el('mr', cells(row))).join(''));
  }

  write(node: MathNode): string {
    switch (node.kind) {
      case 'row':
        return node.items.map((item) => this.write(item)).join('');
      case 'id':
        return this.run(slanted(node.text), [...node.text].length > 1 || /[\u0391-\u03a9]/.test(node.text) ? set('sty', 'p') : '');
      case 'text':
        return this.run(node.text, '<m:nor/>');
      case 'num':
      case 'op':
      case 'space':
        return this.run(node.text);
      case 'fence':
        return el('d', this.settings('d', set('begChr', node.open), set('endChr', node.close)) + this.place('e', node.body));
      case 'frac':
        return el('f', this.settings('f', node.bare ? set('type', 'noBar') : '') + this.place('num', node.num) + this.place('den', node.den));
      case 'sqrt': {
        const degree = node.degree ? this.place('deg', node.degree) : el('deg', '');
        return el('rad', this.settings('rad', node.degree ? '' : set('degHide', 'on')) + degree + this.place('e', node.body));
      }
      case 'accent':
        return this.accent(node);
      case 'script':
        return this.scripts(node);
      case 'nary': {
        const { op, sub, sup, stacked } = node;
        const limits = [set('limLoc', stacked ? 'undOvr' : 'subSup'), sub ? '' : set('subHide', 'on'), sup ? '' : set('supHide', 'on')];
        const places = (sub ? this.place('sub', sub) : el('sub', '')) + (sup ? this.place('sup', sup) : el('sup', ''));
        return el('nary', this.settings('nary', set('chr', op), ...limits) + places + this.place('e', node.body));
      }
      case 'matrix':
        return this.matrix(node);
    }
  }
}

/** Whether a source is written as an equation. A longer one stays words, as on the slide. */
export const isEquation = (source: string | undefined): source is string => !!source && source.length <= LONGEST_EQUATION;

/** An equation for a DrawingML paragraph. `align` is for one that has the paragraph to itself. */
export function unicodeMathToOmml(source: string, look: EquationLook, align?: 'left' | 'center' | 'right'): string {
  const math = `<m:oMath${align ? '' : ` xmlns:m="${NS_M}"`}>${new OfficeMathWriter(look).write(parseUnicodeMath(source))}</m:oMath>`;
  const placed = align ? `<m:oMathPara xmlns:m="${NS_M}">${el('oMathParaPr', set('jc', align))}${math}</m:oMathPara>` : math;
  return `<a14:m xmlns:a14="${NS_A14}">${placed}</a14:m>`;
}

/** A shape with equations, and the one an app that cannot read them takes in its place. */
export const equationOrWords = (withEquations: string, inWords: string): string =>
  `<mc:AlternateContent xmlns:mc="${NS_MC}"><mc:Choice xmlns:a14="${NS_A14}" Requires="a14">${withEquations}</mc:Choice><mc:Fallback>${inWords}</mc:Fallback></mc:AlternateContent>`;
