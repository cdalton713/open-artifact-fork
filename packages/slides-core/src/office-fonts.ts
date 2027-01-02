/**
 * The fonts that come with Office. A reader without Office does not have them,
 * so text may name one undeclared and list what stands in for it after it.
 */

export const OFFICE_FONTS = [
  'Aptos', 'Aptos Display', 'Aptos Narrow', 'Aptos Serif', 'Aptos Mono',
  'Arial Black', 'Arial Narrow', 'Arial Nova', 'Arial Rounded MT Bold', 'Avenir Next LT Pro',
  'Bahnschrift', 'Baskerville Old Face', 'Bodoni MT', 'Bookman Old Style',
  'Calibri Light', 'Calisto MT', 'Candara', 'Century', 'Century Gothic', 'Century Schoolbook', 'Constantia', 'Corbel',
  'Dubai', 'Franklin Gothic Book', 'Franklin Gothic Demi', 'Franklin Gothic Medium',
  'Gill Sans MT', 'Gill Sans Nova', 'Goudy Old Style', 'Leelawadee UI',
  'Lucida Handwriting', 'Lucida Sans', 'Lucida Sans Unicode',
  'Malgun Gothic', 'Meiryo', 'Microsoft JhengHei', 'Microsoft YaHei', 'MS Gothic', 'MS Mincho', 'MS PGothic',
  'Nirmala UI', 'Perpetua', 'Rockwell', 'Sakkal Majalla',
  'Segoe Print', 'Segoe Script', 'Segoe UI Light', 'Segoe UI Semibold', 'SimSun',
  'Traditional Arabic', 'Tw Cen MT', 'Yu Gothic', 'Yu Mincho',
] as const;

const NAMES: ReadonlySet<string> = new Set(OFFICE_FONTS.map((name) => name.toLowerCase()));

export function isOfficeFont(family: string): boolean {
  return NAMES.has(family.trim().toLowerCase());
}
