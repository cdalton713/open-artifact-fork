/**
 * What was said in a recording, from the caption file or transcript an agent has: `.vtt`, `.srt`, YouTube's `json3`,
 * or text with times. A summary or an edited transcript is written from it, so it must be whole and readable: rolling
 * captions repeat each line two or three times and carry tags, and a hand-written parser that loses some of it goes
 * unnoticed. `read-captions` writes it as clean text under its chapters and says how much each chapter holds, which is
 * also what a doc's `coverage` measures a finished tab against (`docs/coverage.ts`).
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';

/** Largest caption or metadata file read: hours of captions are about 2 MB, a video's metadata about 1 MB. */
export const CAPTIONS_MAX_BYTES = 32 * 1024 * 1024;

export interface Cue {
  /** Seconds from the start. */
  t: number;
  text: string;
}

/** What yt-dlp's `-J` says of a video, as far as it is used here. */
export interface VideoMeta {
  language?: string | null;
  duration?: number | null;
  chapters?: { start_time: number; title?: string }[] | null;
  subtitles?: Record<string, unknown> | null;
  automatic_captions?: Record<string, unknown> | null;
}

export class CaptionsError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Scripts whose words have no spaces between them: each character counts as a word (kana too). */
const HAN = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/gu;
const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}'’.%-]*/gu;
const ENDS_IN_HAN = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}，。！？、；：]$/u;

export const hanIn = (text: string): number => text.match(HAN)?.length ?? 0;

/** How much text there is: a Chinese or Japanese character counts as one, and so does a word of any other script. */
export const amountOf = (text: string): number => hanIn(text) + (text.replace(HAN, ' ').match(WORD)?.length ?? 0);

/** `12:40`, `1:02:09` or `00:12:40,500` as seconds. */
export const secondsOf = (time: string): number => time.trim().split(':').reduce((sum, part) => sum * 60 + (parseFloat(part.replace(',', '.')) || 0), 0);

/** Seconds as `12:40`, or `01:02:09` from an hour on. */
export function clock(seconds: number): string {
  const parts = [seconds / 3600, (seconds % 3600) / 60, seconds % 60].map((part) => String(Math.floor(part)).padStart(2, '0'));
  return parts.join(':').replace(/^00:/, '');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'", apos: "'" };

/** A cue's timing line. One that ended up inside a cue's words (a broken file) is not something said. */
const CUE_TIME = String.raw`(?:\d+:)?\d{1,2}:\d{2}[.,]\d+`;
const TIMING = new RegExp(String.raw`^[^\S\n]*${CUE_TIME}[^\S\n]*-->`, 'm');
const STRAY_TIMING = new RegExp(String.raw`(?:\b\d+\s+)?${CUE_TIME}\s*-->\s*${CUE_TIME}`, 'g');

/** A cue's words: no tags (a `<v Name>` voice becomes `Name: `), entities or Markdown bold. */
const tidy = (text: string): string =>
  text
    .replace(STRAY_TIMING, ' ')
    .replace(/<v(?:\.[^\s>]*)? ([^>]+)>/g, '$1: ')
    .replace(/<\/?[a-z\d][^>]*>|\*\*/gi, '')
    .replace(/&(amp|lt|gt|quot|nbsp|apos|#39);/g, (_, name: string) => ENTITIES[name] ?? ' ')
    .replace(/\s+/g, ' ')
    .trim();

const TIME = String.raw`(?:\d{1,2}:)?\d{1,2}:\d{2}`;
/** A line of a transcript that starts a turn: its time first, in brackets after a name, or after a name alone on the line. */
const TIMED_LINE = [
  new RegExp(String.raw`^([^\p{L}\p{N}]{0,4})(${TIME})(?!\d)[\])]?(.*)$`, 'u'),
  new RegExp(String.raw`^([^\d[(]{0,40})[[(](${TIME})[\])](.*)$`),
  new RegExp(String.raw`^(.{1,40}?)\s(${TIME})(\s*)$`),
];
/** A chapter's heading as {@link captionsText} writes it: not something said. */
const OWN_HEADING = /^## .*\(t=\d+\)\s*$/;

/** The lines of a caption file or transcript with their times, in order; none when the text has no times. */
export function cuesOf(raw: string): Cue[] {
  const text = raw.replace(/^\uFEFF/, '');
  const cues: Cue[] = [];
  if (/^\s*\{/.test(text)) {
    let events: { tStartMs?: number; segs?: { utf8?: string }[] }[];
    try {
      events = (JSON.parse(text) as { events?: typeof events }).events ?? [];
    } catch (error) {
      throw new CaptionsError('bad_captions', `The file starts like json3 captions but is not JSON: ${(error as Error).message}`);
    }
    for (const event of events) cues.push({ t: (event.tStartMs ?? 0) / 1000, text: tidy((event.segs ?? []).map((seg) => seg.utf8 ?? '').join('')) });
  } else if (/^\s*<(\?xml|timedtext|transcript|tt)\b/.test(text)) {
    throw new CaptionsError('bad_captions', 'This is a caption file in XML (srv1, srv3 or ttml): ask for json3 or vtt instead (yt-dlp: --sub-format json3/vtt).');
  } else if (TIMING.test(text)) {
    let last = '';
    for (const block of text.split(/\r?\n[^\S\n]*\r?\n/)) {
      const lines = block.split(/\r?\n/);
      const at = lines.findIndex((line) => line.includes('-->'));
      if (at < 0) continue;
      const t = secondsOf(lines[at]!.split('-->')[0]!);
      for (const line of lines.slice(at + 1).map(tidy)) {
        // Rolling captions show a line again with the next one under it.
        if (!line || line === last || line === last.replace(/^[^:]{1,40}: /, '')) continue;
        cues.push({ t, text: line });
        last = line;
      }
    }
  } else {
    for (const line of text.split(/\r?\n/)) {
      if (OWN_HEADING.test(line)) continue;
      const found = TIMED_LINE.map((pattern) => pattern.exec(line)).find(Boolean);
      if (found) cues.push({ t: secondsOf(found[2]!), text: tidy(`${/[\p{L}\p{N}]/u.test(found[1]!) ? found[1] : ''} ${found[3]}`) });
      else if (cues.length && line.trim()) cues.at(-1)!.text += ` ${tidy(line)}`;
    }
  }
  return cues.map((cue) => ({ t: cue.t, text: cue.text.trim() })).filter((cue) => cue.text);
}

/** Words a sponsor's message has and a conversation seldom does. A hint to look there, never a cut. */
const ADVERT = /\bsponsor|brought to you by|promo code|discount code|\buse code \w|赞助|优惠码|本期广告|スポンサー|협찬/i;

export interface CaptionChapter {
  /** Its start in seconds, for a link's `&t=`. */
  t: number;
  at: string;
  title: string;
  words: number;
}

export interface CaptionsText {
  /** `## 12:40 Title (t=760)` per chapter, then lines of about half a minute, each `[12:40] …`. */
  text: string;
  words: number;
  /** When the last words are said: well short of `duration`, part of the recording is missing. */
  last?: string;
  duration?: string;
  chapters: CaptionChapter[];
  /** Where a sponsor's message may be. */
  adverts: { at: string; text: string }[];
}

/** Cues as text to read and work from, under the video's chapters or, without any, every ten minutes. */
export function captionsText(raw: string, meta: VideoMeta = {}): CaptionsText {
  const cues = cuesOf(raw);
  if (!cues.length) return { text: raw.trim(), words: amountOf(raw), chapters: [], adverts: [] };
  const end = Math.max(meta.duration ?? 0, cues.at(-1)!.t);
  const starts = meta.chapters?.length
    ? meta.chapters.map((chapter) => ({ t: chapter.start_time, title: chapter.title ?? '' }))
    : Array.from({ length: Math.max(1, Math.ceil(end / 600)) }, (_, index) => ({ t: index * 600, title: '' }));
  const adverts: CaptionsText['adverts'] = [];
  const out: string[] = [];
  const chapters = starts.map(({ t, title }, index) => {
    const to = starts[index + 1]?.t ?? Infinity;
    const lines: Cue[] = [];
    for (const cue of cues) {
      if ((cue.t < t && index > 0) || cue.t >= to) continue;
      const line = lines.at(-1);
      if (line && cue.t - line.t < 30) line.text += (ENDS_IN_HAN.test(line.text) ? '' : ' ') + cue.text;
      else lines.push({ ...cue });
    }
    for (const line of lines) {
      const found = ADVERT.exec(line.text)?.index;
      if (found !== undefined) adverts.push({ at: clock(line.t), text: line.text.slice(Math.max(0, found - 60), found + 80) });
    }
    out.push(`## ${clock(t)} ${title}`.trimEnd() + ` (t=${Math.floor(t)})`, ...lines.map((line) => `[${clock(line.t)}] ${line.text}`), '');
    return { t: Math.floor(t), at: clock(t), title, words: lines.reduce((sum, line) => sum + amountOf(line.text), 0) };
  });
  return {
    text: out.join('\n').trim(),
    words: cues.reduce((sum, cue) => sum + amountOf(cue.text), 0),
    last: clock(cues.at(-1)!.t),
    ...(meta.duration ? { duration: clock(meta.duration) } : {}),
    chapters,
    adverts,
  };
}

const languageOf = (track: string): string => track.split('-')[0]!.toLowerCase();

export interface CaptionTrack {
  /** The one track to ask for; null when there is none, or when nothing says which language is spoken. */
  track: string | null;
  /** `person`: written or checked by someone. `machine`: recognised. */
  kind?: 'person' | 'machine';
  spoken?: string;
  /** Without a spoken language: the tracks there are. */
  tracks?: string[];
}

/**
 * The caption track to work from: in the language spoken, a person's before the machine's. A video with dubbed sound
 * has a machine track named `<language>-orig` for every dub, so that ending does not say which one was spoken.
 */
export function captionTrackOf(meta: VideoMeta): CaptionTrack {
  const own = Object.keys(meta.subtitles ?? {}).filter((track) => track !== 'live_chat');
  const machine = Object.keys(meta.automatic_captions ?? {});
  const heard = machine.filter((track) => track.endsWith('-orig'));
  if (!own.length && !machine.length) return { track: null };
  const spoken = meta.language || (heard.length === 1 ? heard[0]!.replace(/-orig$/, '') : own.length === 1 && !heard.length ? own[0]! : '');
  if (!spoken) return { track: null, tracks: [...own, ...(heard.length ? heard : machine)].slice(0, 40) };
  const among = (tracks: string[]) => tracks.find((track) => track === spoken) ?? tracks.find((track) => languageOf(track) === languageOf(spoken));
  const person = among(own);
  if (person) return { track: person, kind: 'person', spoken };
  const recognised = among(heard) ?? among(machine);
  return recognised ? { track: recognised, kind: 'machine', spoken } : { track: null, spoken, tracks: own.slice(0, 40) };
}

async function readText(file: string, what: string): Promise<string> {
  let size: number;
  try {
    const found = await stat(file);
    if (!found.isFile()) throw new Error('not a file');
    size = found.size;
  } catch {
    throw new CaptionsError('not_found', `No such ${what}: ${file}`);
  }
  if (size > CAPTIONS_MAX_BYTES) throw new CaptionsError('too_large', `${file} is over ${CAPTIONS_MAX_BYTES / 1024 / 1024} MB.`);
  return readFile(file, 'utf8');
}

/** A caption file or transcript from disk, as {@link cuesOf} takes it. */
export const readCaptionFile = (file: string): Promise<string> => readText(file, 'caption file');

export interface ReadCaptionsArgs {
  file?: string;
  meta?: string;
  out?: string;
}

/**
 * `read-captions`: with `file`, the clean text in `out` and what it holds; with `meta` alone, the track to download.
 * `resolve` maps a path the caller named to one it may use.
 */
export async function readCaptions(args: ReadCaptionsArgs, resolve: (path: string) => string = (path) => path): Promise<Record<string, unknown>> {
  for (const key of ['file', 'meta', 'out'] as const) {
    if (args[key] !== undefined && (typeof args[key] !== 'string' || !isAbsolute(args[key]))) throw new CaptionsError('invalid_argument', `${key} is an absolute path.`);
  }
  let meta: VideoMeta = {};
  if (args.meta !== undefined) {
    try {
      meta = JSON.parse(await readText(resolve(args.meta), 'metadata file')) as VideoMeta;
    } catch (error) {
      if (error instanceof CaptionsError) throw error;
      throw new CaptionsError('bad_meta', `meta is not JSON (yt-dlp --skip-download -J writes it): ${(error as Error).message}`);
    }
  }
  if (args.file === undefined) {
    if (args.meta === undefined) throw new CaptionsError('invalid_argument', 'Give file (a caption file or transcript, with out), or meta alone to learn which caption track to download.');
    return { ok: true, ...captionTrackOf(meta) };
  }
  if (args.out === undefined) throw new CaptionsError('invalid_argument', 'out is the absolute path of the text file to write.');
  const out = resolve(args.out);
  const file = resolve(args.file);
  if (out === file) throw new CaptionsError('invalid_argument', 'out is another file than the one read.');
  const { text, ...facts } = captionsText(await readCaptionFile(file), meta);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${text}\n`);
  return { ok: true, out, ...facts, ...(facts.chapters.length ? {} : { note: 'No times in this text: it was kept as it is.' }) };
}
