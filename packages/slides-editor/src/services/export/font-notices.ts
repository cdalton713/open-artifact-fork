/** The notice that stays with the font files an export carries: whose they are and on what terms. */

/** One family, with its copyright lines and license. */
export interface FontNotice {
  family: string;
  terms: string;
}

/** License texts the editor brings along. */
export interface LicenceTexts {
  /** Copyright lines and license of a Google Fonts family. */
  family(name: string): string | undefined;
  /** The license an id such as `OFL-1.1` stands for. */
  licence(id: string): string | undefined;
}

const NO_TEXTS: LicenceTexts = { family: () => undefined, licence: () => undefined };

const licenceId = (id: string): string => (/^ofl/i.test(id) ? 'OFL-1.1' : /^apache/i.test(id) ? 'Apache-2.0' : /^(ufl|ubuntu)/i.test(id) ? 'UFL-1.0' : id);

export async function bundledLicenceTexts(): Promise<LicenceTexts> {
  try {
    const { fontLicenceNotices, readFontLicenceInventory } = await import('@openartifactsai/motion-core');
    const inventory = await readFontLicenceInventory();
    if (!inventory) return NO_TEXTS;
    return {
      family: (name) => fontLicenceNotices(inventory, [name]).get(name)?.notice.trim(),
      licence: (id) => inventory.texts.find(([known]) => known === licenceId(id))?.[1].trim(),
    };
  } catch {
    return NO_TEXTS;
  }
}

/** Where Google Fonts shows the license of a family. */
export const licencePage = (family: string): string => `https://fonts.google.com/specimen/${encodeURIComponent(family).replace(/%20/g, '+')}/license`;

const PPTX_WORDS =
  'Fonts in this presentation. The files under ppt/fonts/ are TrueType fonts, wrapped as Embedded OpenType. Those of Google Fonts were fetched when the presentation was exported, the others were uploaded with it. ' +
  'A file may hold only some of the characters of its font. Each family below is under its own license: keep this notice with the file when you pass it on.';

const HTML_WORDS =
  'Fonts in this page. The data: addresses in the @font-face rules above hold files of Google Fonts as they were served when the page was saved, unchanged; each is a subset for a range of characters. ' +
  'Each family below is under its own license: keep this comment with the page when you pass it on.';

const notice = (words: string, fonts: readonly FontNotice[]): string => [words, ...fonts.map(({ family, terms }) => [family, terms].filter(Boolean).join('\n\n'))].join('\n\n');

/** The description of a presentation that carries fonts. */
export function presentationFontNotice(fonts: readonly FontNotice[]): string | undefined {
  return fonts.length ? notice(PPTX_WORDS, fonts) : undefined;
}

/** The comment for a page that carries fonts; empty for one that carries none. */
export function pageFontNotice(fonts: readonly FontNotice[]): string {
  if (!fonts.length) return '';
  const text = notice(HTML_WORDS, fonts).replace(/(--!?)>/g, '$1 >').replace(/<!--/g, '<! --');
  return `<!--\n${text}\n-->`;
}

/** The families a page got from Google Fonts, each with its terms. */
export async function pageFontTerms(families: readonly string[], texts: () => Promise<LicenceTexts> = bundledLicenceTexts): Promise<FontNotice[]> {
  if (!families.length) return [];
  const known = await texts();
  return [...new Set(families)].map((family) => ({ family, terms: known.family(family) ?? licencePage(family) }));
}
