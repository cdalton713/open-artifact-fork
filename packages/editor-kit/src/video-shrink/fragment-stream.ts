import { typeAt, type Box } from '../video-codecs/boxes.ts';

const INSPECT_FRAGMENTS = 16;
const RUN_LIMIT = 100_000;

export function preparationPulse(notify: () => void, now = Date.now): () => void {
  const until = now() + 60_000;
  let next = -Infinity;
  return () => {
    const time = now();
    if (time <= next || time >= until) return;
    next = time + 1000;
    notify();
  };
}

function header(view: DataView, pos: number, available: number): Box {
  const size = view.getUint32(pos);
  const start = pos + (size === 1 ? 16 : 8);
  const end = size === 0 ? available : pos + (size === 1 ? Number(view.getBigUint64(pos + 8)) : size);
  if (end < start || end > available) throw new RangeError('incomplete movie box');
  return { type: typeAt(view, pos + 4), from: start, to: end };
}

/** Only fetch the headers of large media blocks. */
async function* directory(file: Blob) {
  let page = new DataView(new ArrayBuffer(0));
  let origin = 0;
  for (let pos = 0; pos + 8 <= file.size;) {
    if (pos + 16 > origin + page.byteLength) {
      origin = pos;
      page = new DataView(await file.slice(pos, pos + 16_384).arrayBuffer());
    }
    const { type, from, to } = header(page, pos - origin, file.size - origin);
    const end = origin + to;
    const read = async () => to <= page.byteLength
      ? new DataView(page.buffer, from, to - from)
      : new DataView(await file.slice(origin + from, end).arrayBuffer());
    yield { type, pos, end, read };
    pos = end;
  }
}

function* children(bytes: DataView) {
  for (let pos = 0; pos < bytes.byteLength;) {
    const item = header(bytes, pos, bytes.byteLength);
    yield { type: item.type, data: new DataView(bytes.buffer, bytes.byteOffset + item.from, item.to - item.from) };
    pos = item.to;
  }
}

type Defaults = [description: number, duration: number, size: number, flags: number];
const inherited = (movie: DataView): Map<number, Defaults> | null => {
  for (const atom of children(movie)) {
    if (atom.type !== 'mvex') continue;
    const tracks = new Map<number, Defaults>();
    for (const { type, data } of children(atom.data)) {
      if (type === 'trex' && data.byteLength >= 24) {
        tracks.set(data.getUint32(4), [data.getUint32(8), data.getUint32(12), data.getUint32(16), data.getUint32(20)]);
      }
    }
    return tracks;
  }
  return null;
};

interface Run {
  track: number;
  defaults: Defaults;
  time: bigint;
  offset: number;
  size: number;
  table: DataView;
}

function sampleTotals(table: DataView, defaults: Defaults) {
  const count = table.getUint32(4);
  const flags = table.getUint32(0);
  const duration = Boolean(flags & 0x100);
  const size = Boolean(flags & 0x200);
  const stride = 4 * (Number(duration) + Number(size) + Number(!!(flags & 0x400)) + Number(!!(flags & 0x800)));
  const start = 8 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0);
  const end = start + stride * count;
  if (end > table.byteLength) throw new RangeError('incomplete samples');
  const sum = (field: number): number => {
    let total = 0;
    for (let at = start; at < end; at += stride) total += table.getUint32(at + field);
    return total;
  };
  return {
    count,
    bytes: size ? sum(duration ? 4 : 0) : count * defaults[2],
    ticks: duration ? BigInt(sum(0)) : BigInt(count) * BigInt(defaults[1]),
    relative: (flags & 1) ? table.getInt32(8) : null,
  };
}

/** A missing offset continues the preceding run, even across a track boundary. */
function collect(group: DataView, start: number, tracks: Map<number, Defaults>, runs: Run[]): boolean {
  const active = new Set<number>();
  let multiple = false;
  let offset = start;
  for (const atom of children(group)) {
    if (atom.type !== 'traf') continue;
    const fields = [...children(atom.data)];
    const info = fields.find(f => f.type === 'tfhd')?.data;
    const clock = fields.find(f => f.type === 'tfdt')?.data;
    if (!info || !clock) throw new RangeError('missing track information');
    const mask = info.getUint32(0);
    const track = info.getUint32(4);
    const base = mask & 1 ? Number(info.getBigUint64(8)) : mask & 0x20000 ? start : offset;
    const defaults: Defaults = [...(tracks.get(track) ?? [1, 0, 0, 0])];
    let field = mask & 1 ? 16 : 8;
    for (const [index, flag] of [2, 8, 16, 32].entries()) {
      if (mask & flag) {
        defaults[index] = info.getUint32(field);
        field += 4;
      }
    }
    let time = clock.getUint8(0) ? clock.getBigUint64(4) : BigInt(clock.getUint32(4));
    offset = base;
    for (const { type, data } of fields) {
      if (type !== 'trun') continue;
      if (active.has(track)) multiple = true;
      active.add(track);
      const { bytes, ticks, count, relative } = sampleTotals(data, defaults);
      if (relative !== null) offset = base + relative;
      if (!count) continue;
      if (runs.length === RUN_LIMIT) throw new RangeError('too many sample runs');
      // Keep the table without retaining a whole read-ahead buffer per fragment.
      const table = new DataView(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
      runs.push({ track, defaults, time, offset, size: bytes, table });
      time += ticks;
      offset += bytes;
    }
  }
  return multiple;
}

/** Pair each new fragment with its own media slice. Data offsets are now local to that pair. */
function prefix(run: Run, sequence: number): Uint8Array<ArrayBuffer> {
  const flags = run.table.getUint32(0);
  const source = flags & 1 ? 12 : 8;
  const extra = run.table.byteLength - source;
  const size = 104 + extra;
  const large = run.size + 8 > 0xffffffff;
  const bytes = new Uint8Array(size + (large ? 16 : 8));
  const view = new DataView(bytes.buffer);
  const write = (pos: number, ...words: number[]) => words.forEach((value, i) => view.setUint32(pos + 4 * i, value));
  const box = (at: number, key: string, length: number, ...body: number[]) => {
    write(at, length);
    for (let i = 0; i < 4; i++) bytes[at + 4 + i] = key.charCodeAt(i);
    write(at + 8, ...body);
  };
  box(0, 'moof', size);
  box(8, 'mfhd', 16, 0, sequence);
  box(24, 'traf', size - 24);
  box(32, 'tfhd', 32, 0x2003a, run.track, ...run.defaults);
  box(64, 'tfdt', 20, 0x01000000);
  view.setBigUint64(76, run.time);
  box(84, 'trun', size - 84, flags | 1, run.table.getUint32(4), bytes.length);
  bytes.set(new Uint8Array(run.table.buffer, run.table.byteOffset + source, extra), 104);
  box(size, 'mdat', large ? 1 : run.size + 8);
  if (large) view.setBigUint64(size + 8, BigInt(run.size + 16));
  return bytes;
}

/** Some recorders put several runs of one track in the same fragment. A demuxer
 * that accepts one run per track would silently drop the remaining packets. */
export async function movieForDecoding(file: Blob, progress: () => void = () => {}): Promise<Blob> {
  try {
    const runs: Run[] = [];
    let init: Blob | undefined;
    let tracks: Map<number, Defaults> | null = null;
    let fragments = 0;
    let rewrite = false;
    for await (const entry of directory(file)) {
      if (entry.pos === 0 && entry.type !== 'ftyp') return file;
      if (entry.type === 'moov' && !init) init = file.slice(0, entry.end);
      if (entry.type === 'mdat' && init && !fragments) return file;
      if (entry.type !== 'moof') continue;
      progress();
      if (!init) return file;
      if (!tracks) {
        const movie = await movieDefaults(init);
        if (!movie) return file;
        tracks = movie;
      }
      if (collect(await entry.read(), entry.pos, tracks, runs)) rewrite = true;
      if (++fragments === INSPECT_FRAGMENTS && !rewrite) return file;
    }
    if (!rewrite || !init) return file;
    const pieces: BlobPart[] = [init];
    for (const [i, run] of runs.entries()) {
      if (run.offset < init.size || run.offset + run.size > file.size) return file;
      pieces.push(prefix(run, i + 1), file.slice(run.offset, run.offset + run.size));
    }
    return new Blob(pieces, { type: file.type });
  } catch {
    return file;
  }
}

async function movieDefaults(init: Blob) {
  for await (const entry of directory(init)) if (entry.type === 'moov') return inherited(await entry.read());
  return null;
}
