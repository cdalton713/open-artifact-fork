/**
 * The files a send handles: what the type's export wrote (checked, since the type may be anyone's), the pictures a form
 * or an agent names, and the ones a form uploaded.
 */

import { createHash, randomBytes } from 'node:crypto';
import { closeSync, copyFileSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { sniffImage, type SendArticle, type SendArticlePicture, type SendFormat, type SendNote } from '@openartifactsai/protocol';
import { inside, realInside } from '../paths.ts';
import { SendFailure, type SendJob, type SendPictureFile } from './provider.ts';

const MB = 1 << 20;
/** A picture a form uploads or a field names. */
export const PICTURE_MAX_BYTES = 10 * MB;
/** What an export may write: its file, an article's JSON, one of its pictures, all of them. */
const FILE_MAX_BYTES = 200 * MB;
const ARTICLE_MAX_BYTES = 8 * MB;
const ARTICLE_PICTURE_MAX_BYTES = 32 * MB;
const ARTICLE_PICTURES_MAX_BYTES = 300 * MB;
const ARTICLE_PICTURES_MAX = 500;

/** The file each format is written to; an article is a folder. */
export const FORMAT_FILES: Readonly<Record<SendFormat, { ext: string; mime: string }>> = Object.freeze({
  article: { ext: '.json', mime: 'application/json' },
  docx: { ext: '.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  markdown: { ext: '.md', mime: 'text/markdown' },
  html: { ext: '.html', mime: 'text/html' },
  pdf: { ext: '.pdf', mime: 'application/pdf' },
  text: { ext: '.txt', mime: 'text/plain' },
});

const EXTENSIONS: Readonly<Record<string, string>> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');
const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
const wrong = (what: string): SendFailure => new SendFailure('upstream_error', `The document could not be converted: ${what}`);

/** What the first bytes of a file say it is, when it is a picture made of pixels. */
export function pictureTypeOf(path: string): string | null {
  const fd = openSync(path, 'r');
  try {
    const head = Buffer.alloc(16);
    return sniffImage(head.subarray(0, readSync(fd, head, 0, head.length, 0)));
  } finally {
    closeSync(fd);
  }
}

/** Something that did not go along, as an export or a program says it. */
export function sendNotesOf(value: unknown): SendNote[] {
  return (Array.isArray(value) ? value : []).slice(0, 200).flatMap((note: unknown): SendNote[] => {
    if (typeof note === 'string') return note.trim() ? [{ code: 'warning', what: note.trim().slice(0, 500), count: 1 }] : [];
    if (!isRecord(note) || typeof note.what !== 'string' || !note.what.trim()) return [];
    return [{ code: note.code === 'dropped' || note.code === 'kept_as_text' ? note.code : 'warning', what: note.what.trim().slice(0, 500), count: Math.max(1, Math.floor(number(note.count))) }];
  });
}

/** What did not go along, in words: for an agent and a terminal (the pages have their own). */
export function sendNoteText({ code, what, count }: SendNote): string {
  if (code === 'warning') return what;
  return `${code === 'dropped' ? 'Left out' : 'Sent as plain text'}: ${what.replace(/_/g, ' ')}${count > 1 ? ` (${count})` : ''}.`;
}

/** The one file an export wrote into `folder`: where it was asked to, or where it says it did, inside it. */
export function exportedFile(folder: string, asked: string, said: unknown): { path: string; bytes: number } {
  for (const path of [asked, ...(typeof said === 'string' && said ? [said] : [])]) {
    try {
      if (!lstatSync(path).isFile() || !realInside(folder, path)) continue;
    } catch {
      continue;
    }
    const bytes = statSync(path).size;
    if (!bytes) throw wrong('the file is empty.');
    if (bytes > FILE_MAX_BYTES) throw new SendFailure('too_large', `The converted document is ${Math.ceil(bytes / MB)} MB; at most ${FILE_MAX_BYTES / MB} MB can be sent.`, { data: { limit: FILE_MAX_BYTES, actual: bytes } });
    return { path, bytes };
  }
  throw wrong('its export wrote no file.');
}

/** An `article` export's folder: `article.json` and its pictures, each checked to be a picture inside it. */
export function exportedArticle(folder: string): { path: string; bytes: number; article: NonNullable<SendJob['article']> } {
  const { path, bytes } = exportedFile(folder, join(folder, 'article.json'), undefined);
  if (bytes > ARTICLE_MAX_BYTES) throw new SendFailure('too_large', `The text is ${Math.ceil(bytes / MB)} MB; at most ${ARTICLE_MAX_BYTES / MB} MB can be sent.`, { data: { field: 'text', limit: ARTICLE_MAX_BYTES, actual: bytes } });
  let read: unknown;
  try {
    read = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw wrong('article.json is not JSON.');
  }
  const value = read as Partial<SendArticle> | null;
  if (!isRecord(value) || value.v !== 1 || typeof value.html !== 'string' || !Array.isArray(value.pictures)) throw wrong('article.json is not an article this version knows.');
  if (value.pictures.length > ARTICLE_PICTURES_MAX) throw new SendFailure('too_large', `It has ${value.pictures.length} pictures; at most ${ARTICLE_PICTURES_MAX} can be sent.`, { data: { field: 'pictures', limit: ARTICLE_PICTURES_MAX, actual: value.pictures.length } });
  let total = 0;
  const pictures = value.pictures.map((picture: unknown): SendArticlePicture & { path: string } => {
    if (!isRecord(picture) || typeof picture.name !== 'string' || !/^p\d{1,6}$/.test(picture.name) || typeof picture.file !== 'string') throw wrong('a picture has no name or file.');
    const { name, file } = picture;
    let at: string;
    let size: number;
    try {
      at = inside(folder, file);
      if (!lstatSync(at).isFile() || !realInside(folder, at)) throw new Error('not a file in the folder');
      size = statSync(at).size;
    } catch {
      throw wrong(`the picture ${name} is not in its folder.`);
    }
    if (size > ARTICLE_PICTURE_MAX_BYTES) throw new SendFailure('too_large', `The picture ${name} is ${Math.ceil(size / MB)} MB.`, { data: { field: 'pictures', limit: ARTICLE_PICTURE_MAX_BYTES, actual: size } });
    total += size;
    const mime = pictureTypeOf(at);
    if (!mime) throw wrong(`${name} is not a PNG, JPEG, WebP or GIF picture.`);
    return { name, key: text(picture.key, 200) || name, file, mime, bytes: size, alt: text(picture.alt, 2000), w: number(picture.w), h: number(picture.h), ...(picture.formula === true ? { formula: true } : {}), path: at };
  });
  if (total > ARTICLE_PICTURES_MAX_BYTES) throw new SendFailure('too_large', `Its pictures are ${Math.ceil(total / MB)} MB together.`, { data: { field: 'pictures', limit: ARTICLE_PICTURES_MAX_BYTES, actual: total } });
  return {
    path,
    bytes,
    article: {
      v: 1,
      title: text(value.title, 1000),
      digest: text(value.digest, 1000),
      language: text(value.language, 40),
      html: value.html,
      characters: number(value.characters),
      pictures,
      notes: sendNotesOf(value.notes),
    },
  };
}

/** A copy of a picture a field names, in the send's own folder: what is checked is what is sent. */
export function fieldPicture(folder: string, field: { name: string; label: string }, path: string): SendPictureFile {
  const refuse = (code: 'invalid_request' | 'too_large', message: string, data = {}): SendFailure => new SendFailure(code, `${field.label}: ${message}`, { data: { field: field.name, ...data } });
  const copy = join(folder, `field-${randomBytes(4).toString('hex')}`);
  let bytes: number;
  let mime: string | null;
  try {
    if (!statSync(path).isFile()) throw new Error('not a file');
    bytes = statSync(path).size;
    if (bytes > PICTURE_MAX_BYTES) throw refuse('too_large', `the picture is ${Math.ceil(bytes / MB)} MB; at most ${PICTURE_MAX_BYTES / MB} MB fit.`, { limit: PICTURE_MAX_BYTES, actual: bytes });
    mime = pictureTypeOf(path);
    if (!mime) throw refuse('invalid_request', 'a PNG, JPEG, WebP or GIF picture is needed.');
    copyFileSync(path, `${copy}${EXTENSIONS[mime]}`);
  } catch (error) {
    if (error instanceof SendFailure) throw error;
    throw refuse('invalid_request', 'the picture cannot be read.');
  }
  const kept = readFileSync(`${copy}${EXTENSIONS[mime]}`);
  return { path: `${copy}${EXTENSIONS[mime]}`, mime, bytes: kept.length, key: createHash('sha256').update(kept).digest('hex').slice(0, 32) };
}

/** Pictures the send form uploaded, kept in a temporary folder until they are sent or an hour is over. */
export class SendUploads {
  readonly #root: string;
  readonly #keepMs: number;
  readonly #kept = new Map<string, { path: string; bytes: number; at: number }>();
  #dir: string | null = null;

  constructor(options: { tmpRoot?: string; keepMs?: number } = {}) {
    this.#root = options.tmpRoot ?? tmpdir();
    this.#keepMs = options.keepMs ?? 3_600_000;
  }

  /** Keeps a picture; what a field calls it (`upload/<id>`). */
  add(bytes: Uint8Array): string {
    if (bytes.length > PICTURE_MAX_BYTES) throw new SendFailure('too_large', `The picture is larger than ${PICTURE_MAX_BYTES / MB} MB.`, { data: { limit: PICTURE_MAX_BYTES, actual: bytes.length } });
    const mime = sniffImage(bytes);
    if (!mime) throw new SendFailure('invalid_request', 'A PNG, JPEG, WebP or GIF picture is needed.');
    this.sweep();
    // A form that uploads again and again keeps its last ones.
    let total = bytes.length;
    for (const [id, kept] of [...this.#kept].reverse()) if ((total += kept.bytes) > 10 * PICTURE_MAX_BYTES) this.#drop(id);
    this.#dir ??= realpathSync(mkdtempSync(join(this.#root, 'open-artifacts-send-uploads-')));
    const id = randomBytes(16).toString('hex');
    const path = join(this.#dir, `${id}${EXTENSIONS[mime]}`);
    writeFileSync(path, bytes, { mode: 0o600 });
    this.#kept.set(id, { path, bytes: bytes.length, at: Date.now() });
    return `upload/${id}`;
  }

  /** The file of an `upload/<id>`, while it is kept. */
  path(ref: string): string | null {
    this.sweep();
    return this.#kept.get(ref.replace(/^upload\//, ''))?.path ?? null;
  }

  sweep(): void {
    for (const [id, kept] of this.#kept) if (Date.now() - kept.at > this.#keepMs) this.#drop(id);
  }

  #drop(id: string): void {
    const kept = this.#kept.get(id);
    this.#kept.delete(id);
    if (kept) rmSync(kept.path, { force: true });
  }

  close(): void {
    this.#kept.clear();
    if (this.#dir && basename(this.#dir).startsWith('open-artifacts-send-uploads-')) rmSync(this.#dir, { recursive: true, force: true });
    this.#dir = null;
  }
}
