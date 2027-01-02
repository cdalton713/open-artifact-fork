/**
 * Alt text nobody wrote: many apps hand a picture over with its file name as
 * its description. A picture already on the board and one being pasted are
 * judged apart: a pasted "WhatsApp Image … .jpeg" is kept, for one.
 */

const MEDIA_EXTENSIONS: ReadonlySet<string> = new Set(
  'png jpg jpeg jfif pjpeg pjpg pjp gif webp avif apng svg heic heif bmp ico tif tiff jxl mp4 m4v webm mov'.split(' '),
);

/** What cameras, screen captures and copies are named with, spelled in lowercase. */
const DEVICE_WORDS: ReadonlySet<string> = new Set([
  ...['screenshot', 'screen shot', 'screencast', 'screen cast'].flatMap((capture) => [capture, `${capture} from`]),
  'screen recording',
  'whatsapp image',
  'whatsapp video',
  ...'image photo img dsc dscn dscf pxl vid untitled copy at am pm'.split(' '),
]);
const LONGEST_DEVICE_WORDS = 3;

/** Camera prefixes with the picture's number right behind them (`img2043`). */
const NUMBERED_PREFIXES: ReadonlySet<string> = new Set(['img', 'dsc', 'dscn', 'dscf', 'vid']);

const NAME_PUNCTUATION = '()[].,:-';

/** `name` without its picture or video extension; `undefined` when it has none. */
function mediaFileStem(name: string): string | undefined {
  const dot = name.lastIndexOf('.');
  return dot >= 0 && MEDIA_EXTENSIONS.has(name.slice(dot + 1).toLowerCase()) ? name.slice(0, dot) : undefined;
}

function isNumbered(word: string): boolean {
  const digits = word.search(/\d/);
  return digits >= 0 && /^\d+$/.test(word.slice(digits)) && (digits === 0 || NUMBERED_PREFIXES.has(word.slice(0, digits)));
}

/** Whether a name is made of nothing but device words, numbers and punctuation. */
export function namedByDevice(stem: string): boolean {
  const text = stem.toLowerCase().replaceAll('_', ' ');
  const words = [...text.matchAll(/[a-z0-9]+/g)].map((match) => ({ from: match.index, to: match.index + match[0].length }));
  let read = 0;
  for (let i = 0; i < words.length; ) {
    const first = words[i]!;
    if ([...text.slice(read, first.from)].some((char) => char.trim() !== '' && !NAME_PUNCTUATION.includes(char))) return false;
    let taken = isNumbered(text.slice(first.from, first.to)) ? 1 : 0;
    for (let count = Math.min(LONGEST_DEVICE_WORDS, words.length - i); count > taken; count -= 1) {
      if (DEVICE_WORDS.has(text.slice(first.from, words[i + count - 1]!.to))) taken = count;
    }
    if (taken === 0) return false;
    i += taken;
    read = words[i - 1]!.to;
  }
  return [...text.slice(read)].every((char) => char.trim() === '' || NAME_PUNCTUATION.includes(char));
}

/** Whether a picture's alt text is only the file name it came with. */
export function isAutomaticPictureName(alt: string): boolean {
  const name = alt.trim();
  const stem = mediaFileStem(name);
  return stem !== undefined && (!/\s/.test(name) || namedByDevice(stem));
}

/** Whether a description pasted with a picture (already on one line) is only its file name. */
export function isPastedFileName(alt: string): boolean {
  const stem = mediaFileStem(alt);
  if (stem === undefined || stem === '') return false;
  if (!/\s/.test(stem)) return true;
  const lower = stem.toLowerCase();
  const capture = ['screenshot ', 'screen shot '].find((start) => lower.startsWith(start));
  if (capture !== undefined) return stem.length > capture.length && stem.length <= capture.length + 80;
  return lower.startsWith('image (') && lower.endsWith(')') && /^\d+$/.test(lower.slice('image ('.length, -1));
}
