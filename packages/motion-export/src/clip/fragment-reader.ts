import { boxesIn, readMoov, typeAt, type Box } from '@openartifactsai/editor-kit/video-codecs';

interface Region {
  start: number;
  end: number;
}

interface Defaults {
  description: number;
  duration: number;
  bytes: number;
  flags: number;
}

interface Chunk extends Region {
  track: number;
  decode: bigint;
  sample: Defaults;
  mode: number;
  count: number;
  table: Uint8Array;
}

const FRAGMENT_LIMIT = 100_000;
const METADATA_LIMIT = 64 << 20;

/** Offsets in the directory are absolute. The movie may be many gigabytes long. */
async function* directory(file: Blob): AsyncGenerator<Region & { type: string; body: number }> {
  let page = new DataView(new ArrayBuffer(0));
  let base = 0;
  for (let start = 0; start < file.size;) {
    if (start + 16 > base + page.byteLength) {
      page = new DataView(await file.slice(start, start + 65_536).arrayBuffer());
      base = start;
    }
    const offset = start - base;
    const size = page.getUint32(offset);
    const type = typeAt(page, offset + 4);
    const body = start + (size === 1 ? 16 : 8);
    const end = size === 0 ? file.size : start + (size === 1 ? Number(page.getBigUint64(offset + 8)) : size);
    if (end < body || end > file.size) throw new Error('incomplete movie box');
    yield { start, end, type, body };
    start = end;
  }
}

function table(view: DataView, region?: Box): Box[] {
  const from = region?.from ?? 0;
  const to = region?.to ?? view.byteLength;
  const boxes = boxesIn(view, from, to);
  if ((boxes.at(-1)?.to ?? from) !== to) throw new Error('invalid box table');
  return boxes;
}

function sampleDescriptions(header: DataView): Map<number, Defaults> {
  const defaults = new Map<number, Defaults>();
  const extension = table(header).find((b) => b.type === 'mvex');
  if (extension) {
    for (const box of table(header, extension)) {
      if (box.type !== 'trex') continue;
      if (box.to - box.from < 24) throw new Error('incomplete sample description');
      const at = box.from;
      defaults.set(header.getUint32(at + 4), {
        description: header.getUint32(at + 8), duration: header.getUint32(at + 12),
        bytes: header.getUint32(at + 16), flags: header.getUint32(at + 20),
      });
    }
  }
  return defaults;
}

interface TrackCursor {
  track: number;
  sample: Defaults;
  base: number;
  decode: bigint;
  position: number;
}

function trackCursor(view: DataView, boxes: Box[], defaults: Map<number, Defaults>, fragment: number, inherited: number): TrackCursor {
  const header = boxes.find((b) => b.type === 'tfhd');
  const time = boxes.find((b) => b.type === 'tfdt');
  if (!header || !time || boxes.some((b) => ['senc', 'saio', 'saiz'].includes(b.type))) throw new Error('unsupported track fragment');
  const tfhd = new DataView(view.buffer, view.byteOffset + header.from, header.to - header.from);
  const tfdt = new DataView(view.buffer, view.byteOffset + time.from, time.to - time.from);
  const flags = tfhd.getUint32(0);
  const track = tfhd.getUint32(4);
  const sample = { ...defaults.get(track) ?? { description: 1, duration: 0, bytes: 0, flags: 0 } };
  let offset = 8;
  let base = flags & 0x20000 ? fragment : inherited;
  if (flags & 1) {
    base = Number(tfhd.getBigUint64(offset));
    offset += 8;
  }
  for (const [mask, field] of [[2, 'description'], [8, 'duration'], [16, 'bytes'], [32, 'flags']] as const) {
    if (flags & mask) {
      sample[field] = tfhd.getUint32(offset);
      offset += 4;
    }
  }
  const decode = tfdt.getUint8(0) === 1 ? tfdt.getBigUint64(4) : BigInt(tfdt.getUint32(4));
  return { track, sample, base, decode, position: base };
}

function readChunk(view: DataView, run: Box, cursor: TrackCursor): Chunk {
  const body = new DataView(view.buffer, view.byteOffset + run.from, run.to - run.from);
  const count = body.getUint32(4);
  const mode = body.getUint32(0);
  const row = [0x100, 0x200, 0x400, 0x800].reduce((width, flag) => width + (mode & flag ? 4 : 0), 0);
  const data = mode & 1 ? 12 : 8;
  const first = data + (mode & 4 ? 4 : 0);
  if (first + count * row !== body.byteLength) throw new Error('inconsistent sample count');
  const start = mode & 1 ? cursor.base + body.getInt32(8) : cursor.position;
  const { track, sample, decode } = cursor;
  const total = (mask: number, field: number, fallback: number): number => {
    if (!(mode & mask)) return fallback * count;
    let sum = 0;
    for (let i = first + field; i < body.byteLength; i += row) sum += body.getUint32(i);
    return sum;
  };
  const length = total(0x200, mode & 0x100 ? 4 : 0, sample.bytes);
  const ticks = total(0x100, 0, sample.duration);
  if (!Number.isSafeInteger(length) || !Number.isSafeInteger(ticks) || (count && (!ticks || !length))) throw new Error('incomplete sample sizes');
  cursor.position = start + length;
  cursor.decode += BigInt(ticks);
  return {
    track, start, end: cursor.position, decode, sample, mode, count,
    table: new Uint8Array(body.buffer, body.byteOffset + data, body.byteLength - data),
  };
}

/** Each run gets its own adjacent mdat. Seeking then needs no absolute offsets or external fragment index. */
function chunkHeader(chunk: Chunk, ordinal: number): Uint8Array<ArrayBuffer> {
  const { sample, table } = chunk;
  const size = chunk.end - chunk.start;
  const bytes = new Uint8Array(112 + table.byteLength);
  const writer = new DataView(bytes.buffer);
  function box(offset: number, length: number, name: string, ...fields: number[]): void {
    writer.setUint32(offset, length);
    for (let i = 0; i < 4; i++) writer.setUint8(offset + 4 + i, name.charCodeAt(i));
    fields.forEach((value, i) => writer.setUint32(offset + 8 + 4 * i, value));
  }
  box(0, bytes.length - 8, 'moof');
  box(8, 16, 'mfhd', 0, ordinal);
  box(24, bytes.length - 32, 'traf');
  box(32, 32, 'tfhd', 0x2003a, chunk.track, sample.description, sample.duration, sample.bytes, sample.flags);
  box(64, 20, 'tfdt', 0x1000000);
  writer.setBigUint64(76, chunk.decode);
  box(84, 20 + table.byteLength, 'trun', chunk.mode | 1, chunk.count, bytes.length);
  bytes.set(table, 104);
  box(bytes.length - 8, size + 8, 'mdat');
  return bytes;
}

/** Keep the original data on disk. Read only the movie and fragment directories to split interleaved runs. */
export async function seekableMovie(file: Blob, progress?: () => void): Promise<Blob> {
  try {
    if (file.size < 8 || typeAt(new DataView(await file.slice(0, 8).arrayBuffer()), 4) !== 'ftyp') return file;
    const media: Region[] = [];
    const chunks: Chunk[] = [];
    let defaults: Map<number, Defaults> | undefined;
    let prefix = 0;
    let budget = METADATA_LIMIT;
    let checked = 0;
    let split = false;
    for await (const entry of directory(file)) {
      if (entry.type === 'moov') {
        if (prefix) return file;
        prefix = entry.end;
      }
      if (entry.type === 'mdat') {
        if (!checked) return file;
        media.push({ start: entry.body, end: entry.end });
      }
      if (entry.type !== 'moof') continue;
      if (!prefix || (budget -= entry.end - entry.body) < 0) return file;
      progress?.();
      if (!defaults) {
        const header = await readMoov(file);
        if (!header) return file;
        defaults = sampleDescriptions(header);
      }
      const view = new DataView(await file.slice(entry.body, entry.end).arrayBuffer());
      const seen = new Set<number>();
      let inherited = entry.start;
      for (const region of table(view)) {
        if (region.type !== 'traf') continue;
        const boxes = table(view, region);
        const cursor = trackCursor(view, boxes, defaults, entry.start, inherited);
        for (const run of boxes) {
          if (run.type !== 'trun') continue;
          if (seen.has(cursor.track)) split = true;
          seen.add(cursor.track);
          const chunk = readChunk(view, run, cursor);
          if (chunk.count) chunks.push(chunk);
          if (chunks.length > FRAGMENT_LIMIT) return file;
        }
        inherited = cursor.position;
      }
      if (++checked === 16 && !split) return file;
    }
    if (!split || !chunks.length) return file;
    const out: BlobPart[] = [file.slice(0, prefix)];
    let index = 0;
    let last = 0;
    for (const chunk of chunks.slice().sort((a, b) => a.start - b.start)) {
      while (media[index] && media[index]!.end <= chunk.start) index++;
      const section = media[index];
      if (!section || chunk.start < section.start || chunk.end > section.end || chunk.start < last || chunk.end - chunk.start > 0xfffffff7) return file;
      last = chunk.end;
    }
    chunks.forEach((chunk, i) => out.push(chunkHeader(chunk, i + 1), file.slice(chunk.start, chunk.end)));
    return new Blob(out, { type: file.type });
  } catch {
    return file;
  }
}
