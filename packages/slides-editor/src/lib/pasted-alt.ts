/** The words for a picture pasted as a file, read from what was copied along with it. */

import { altIsFileName } from '@openartifactsai/slides-core';

const LONGEST = 250;
/** What browsers and apps wrap a copied picture in. */
const WRAPPERS = new Set(['html', 'head', 'meta', 'body']);
const COMMENTS = ['<!--StartFragment-->', '<!--EndFragment-->'];
const PICTURE_FILE = 'png jpg jpeg jfif pjpg pjpeg pjp gif webp avif apng svg heic heif bmp ico tif tiff jxl mp4 m4v webm mov'.split(' ');
/** Names for characters, beyond code points, that a copied `alt` is written with: each character, then its name. */
const NAMED = new Map(
  ['&amp', "'apos", '\u2022bull', '>gt', '\u2026hellip', '\u201cldquo', '\u2018lsquo', '<lt', '\u2014mdash', '\u00b7middot', '\u00a0nbsp', '\u2013ndash', '"quot', '\u201drdquo', '\u2019rsquo', '\u00a7sect'].map(
    (pair) => [pair.slice(1), pair.charAt(0)] as const,
  ),
);

/** One tag at the start of `html`: its name, its quoted attributes and its length. */
function tagAt(html: string): { name: string; said: Map<string, string>; length: number } | undefined {
  const name = /^<\/?([a-z]+)/i.exec(html);
  if (!name) return undefined;
  const said = new Map<string, string>();
  let at = name[0].length;
  for (;;) {
    const attribute = /^\s+([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(html.slice(at));
    if (!attribute) break;
    said.set(attribute[1]!.toLowerCase(), attribute[2] ?? attribute[3] ?? '');
    at += attribute[0].length;
  }
  const end = /^\s*\/?>/.exec(html.slice(at));
  return end ? { name: name[1]!.toLowerCase(), said, length: at + end[0].length } : undefined;
}

/** The attributes of the picture when `html` holds one and nothing else. */
function lonePicture(html: string): Map<string, string> | undefined {
  let rest = html.replace(/\0$/, '').trim();
  let picture: Map<string, string> | undefined;
  while (rest !== '') {
    const comment = COMMENTS.find((mark) => rest.startsWith(mark));
    const tag = comment ? undefined : tagAt(rest);
    if (!comment && !tag) return undefined;
    if (tag?.name === 'img') {
      if (picture) return undefined;
      picture = tag.said;
    } else if (tag && !WRAPPERS.has(tag.name)) return undefined;
    rest = rest.slice(comment?.length ?? tag!.length).trimStart();
  }
  return picture;
}

function decoded(value: string): string {
  return value.replace(/&(#?\w{2,8});/g, (entity, name: string) => {
    if (!name.startsWith('#')) return NAMED.get(name) ?? entity;
    const code = /^#x/i.test(name) ? Number(`0${name.slice(1)}`) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : entity;
  });
}

const upTo = (text: string): string => [...text].slice(0, LONGEST).join('');

/** A name a camera, a screenshot tool or a browser gave the file. */
function namesFile(text: string): boolean {
  const dot = text.lastIndexOf('.');
  if (dot < 1 || !PICTURE_FILE.includes(text.slice(dot + 1).toLowerCase())) return false;
  const stem = text.slice(0, dot).toLowerCase();
  if (!/\s/.test(stem)) return true;
  const shot = ['screenshot ', 'screen shot '].find((start) => stem.startsWith(start));
  if (shot) return stem.length > shot.length && stem.length <= shot.length + 80;
  return /^image \(\d+\)$/.test(stem);
}

const isBlank = (text: string): boolean => /^[\u2800\p{Default_Ignorable_Code_Point}\p{C}\s]*$/u.test(text);
const isAddress = (text: string): boolean => /^https?:\/\/./.test(text) && !/\s/.test(text);
/** What this editor puts before the name of a file it was given. */
const GIVEN = ['Pasted ', 'Dropped '];

/** A picture's own `alt`, tidied: '' when nothing in it can be read, or when it only names a file. */
export function statedAlt(alt: string | undefined): string {
  const text = upTo(decoded((alt ?? '').slice(0, 4000)).slice(0, 4000).replace(/\s+/g, ' ').trim());
  return isBlank(text) || namesFile(text) ? '' : text;
}

/** The words for one pasted picture file: its `alt` where it was copied from, else the text copied with it. '' without either. */
export function pastedFileAlt(html: string, text: string): string {
  const picture = lonePicture(html);
  if (!picture) return '';
  const ours = html.includes('data-open-artifacts-');
  const alt = ours && text.trim() !== '' ? '' : statedAlt(picture.get('alt'));
  if (alt !== '' && !(ours && altIsFileName(alt.slice(GIVEN.find((start) => alt.startsWith(start))?.length ?? 0)))) return alt;
  const words = text.trim();
  if (words === '' || isAddress(words)) return '';
  return upTo(text.slice(0, 1000).trim().replace(/\s+/g, (gap) => (/[\r\n\t]/.test(gap) ? ', ' : gap)));
}
