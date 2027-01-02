/**
 * SVG files that show other pictures. A browser draws an SVG picture without
 * loading anything the file names, so those places stay empty: the pictures
 * are read here and written into the drawing.
 */

/** How many pictures already read are kept, and how many filled drawings a page should keep. */
export const DRAWINGS_KEPT = 24;
/** The most characters of pictures written into one drawing. */
export const DRAWING_PICTURES_MAX = 33_554_432;

/** Where a drawing names a file. */
interface Mention {
  name: string;
  from: number;
  to: number;
}

/** The signs that open and close an address, as markup may write them. */
const QUOTES = ['"', "'", '&quot;', '&apos;', '&#34;', '&#39;'];

/** Where `svg` names a file: in an `href` or a `src`, or in a CSS `url()`. Its own parts (`#id`) and inlined files are left out. */
function mentionsIn(svg: string): Mention[] {
  const found: Mention[] = [];
  for (const opener of svg.matchAll(/\b(?:(?:href|src)\s*=|url\()\s*/g)) {
    if (svg[opener.index - 1] === '-') continue;
    const start = opener.index + opener[0].length;
    const quote = QUOTES.find((sign) => svg.startsWith(sign, start)) ?? '';
    if (!quote && !opener[0].startsWith('url')) continue;
    const from = start + quote.length;
    if (svg[from] === '#' || svg.startsWith('data:', from)) continue;
    const to = svg.indexOf(quote || ')', from);
    if (to > from) found.push({ name: svg.slice(from, to).trim().replaceAll('&amp;', '&'), from, to });
  }
  return found;
}

/** The files an SVG names, once each. */
export function filesNamedIn(svg: string): string[] {
  return [...new Set(mentionsIn(svg).map((mention) => mention.name))];
}

export interface DrawingFiles {
  /** The full address of a file the drawing at `drawing` names; null for one that is not the artifact's own, which is left alone. */
  address(name: string, drawing: string): string | null;
  /** The picture at an address as a data URL; null when it cannot be read now. */
  read(address: string): Promise<string | null>;
}

export interface FilledDrawing {
  svg: string;
  /** False when a picture could not be read: its place is empty, and it is read again the next time. */
  complete: boolean;
}

/** Writes pictures into drawings, keeping the last ones read. */
export class DrawingPictures {
  private readonly pictures = new Map<string, Promise<string | null>>();
  private readonly files: DrawingFiles;
  private readonly most: number;

  constructor(files: DrawingFiles, most: number = DRAWING_PICTURES_MAX) {
    this.files = files;
    this.most = most;
  }

  private picture(address: string): Promise<string | null> {
    const kept = this.pictures.get(address);
    if (kept) return kept;
    const reading = this.files.read(address).catch(() => null).then((picture) => {
      if (!picture && this.pictures.get(address) === reading) this.pictures.delete(address);
      return picture;
    });
    this.pictures.set(address, reading);
    if (this.pictures.size > DRAWINGS_KEPT) this.pictures.delete(this.pictures.keys().next().value!);
    return reading;
  }

  /** `svg`, the text of the drawing at `drawing`, with the artifact's pictures it names written in. */
  async fill(svg: string, drawing: string): Promise<FilledDrawing> {
    const mentions = mentionsIn(svg).flatMap((mention) => {
      const address = this.files.address(mention.name, drawing);
      return address === null ? [] : [{ ...mention, address }];
    });
    if (mentions.length === 0) return { svg, complete: true };
    const read = new Map<string, string | null>();
    await Promise.all([...new Set(mentions.map((mention) => mention.address))].map(async (address) => {
      read.set(address, await this.picture(address));
    }));
    let room = this.most;
    let at = 0;
    let filled = '';
    for (const { address, from, to } of mentions) {
      const picture = read.get(address);
      // Too much for this drawing: a smaller picture after it may still fit.
      if (!picture || picture.length > room || from < at) continue;
      room -= picture.length;
      filled += svg.slice(at, from) + picture;
      at = to;
    }
    return { svg: filled + svg.slice(at), complete: [...read.values()].every((picture) => picture !== null) };
  }
}
