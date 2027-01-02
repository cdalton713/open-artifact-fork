/**
 * Remove embedded coordinates without changing encoded pixels or samples.
 * All parsing is restricted to metadata records. In particular, arbitrary
 * text in compressed image data or in a video frame is never rewritten.
 */
import { cleanMovie } from './movie-tags.ts';

interface Span { from: number; end: number }

export class Metadata {
  readonly view: DataView;
  changed = false;
  private reads = 0;
  private readonly decoder = new TextDecoder('iso-8859-1');

  readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  }

  check(valid: unknown): asserts valid {
    this.expect(valid && ++this.reads <= 250_000);
  }

  /** A check that costs nothing, for a walk that always moves on and so ends by itself. */
  expect(valid: unknown): asserts valid {
    if (!valid) throw new Error('Cannot safely read embedded location information.');
  }

  text(at: number, size: number): string {
    return this.decoder.decode(this.bytes.subarray(at, at + size));
  }

  erase(from: number, until: number, pad = 0): void {
    this.check(from >= 0 && from <= until && until <= this.bytes.length);
    this.bytes.fill(pad, from, until);
    this.changed = true;
  }

  /** Modify values in place. A single-byte decoding keeps byte offsets exact even in UTF-8. */
  xml(from: number, end: number): void {
    const text = this.text(from, end - from);
    this.check(!/g\0+p\0+s\0/i.test(text));
    // Handle both compact attributes and RDF elements. Unbalanced or split XMP needs re-encoding.
    const field = /\b(?:[\w.-]+:)?(?:GPS[\w.-]+|location\.iso6709)\b/gi;
    for (let match; (match = field.exec(text));) {
      if (text.slice(match.index - 2, match.index) === '</') continue;
      const suffix = text.slice(field.lastIndex, field.lastIndex + 128);
      const quote = /^\s*=\s*(['"])/.exec(suffix);
      const element = /^\s*>/.exec(suffix);
      if (!element && !quote) {
        this.check(!match[0].includes(':') || /^\s*\/>/.test(suffix));
        continue;
      }
      const start = field.lastIndex + (quote ?? element)![0].length;
      const closing = quote ? quote[1]! : `</${match[0]}>`;
      const stop = text.indexOf(closing, start);
      this.check(stop >= start);
      this.erase(from + start, from + stop, 32);
      field.lastIndex = stop + closing.length;
    }
  }

  /** One XML packet kept in several pieces: a value may run from one piece into the next. */
  xmlAcross(pieces: readonly Span[]): void {
    const packet = new Metadata(new Uint8Array(pieces.reduce((size, piece) => size + piece.end - piece.from, 0)));
    let at = 0;
    const placed = pieces.map(({ from, end }) => ({ from, end, at: (at += end - from) - (end - from) }));
    for (const piece of placed) packet.bytes.set(this.bytes.subarray(piece.from, piece.end), piece.at);
    packet.xml(0, packet.bytes.length);
    if (!packet.changed) return;
    for (const piece of placed) {
      this.bytes.set(packet.bytes.subarray(piece.at, piece.at + piece.end - piece.from), piece.from);
    }
    this.changed = true;
  }

  /** PNG chunks and Matroska CRC elements use the same polynomial, with different byte order. */
  checksum(begin: number, end: number, destination: number, little = false): void {
    let state = 0xffffffff;
    for (let i = begin; i < end; i++) {
      state ^= this.bytes[i]!;
      for (let n = 8; n; n--) state = state & 1 ? 0xedb88320 ^ (state >>> 1) : state >>> 1;
    }
    this.view.setUint32(destination, state ^ 0xffffffff, little);
  }
}

/** Byte width of a single TIFF field value. Unknown types must not be copied through. */
function tiffWidth(type: number): number {
  if ([1, 2, 6, 7].includes(type)) return 1; // byte, ASCII, signed byte, undefined
  if (type === 3 || type === 8) return 2; // short
  if ([4, 9, 11, 13].includes(type)) return 4; // long, float or IFD pointer
  if ([5, 10, 12].includes(type)) return 8; // rational or double
  return NaN;
}

/** Follow TIFF pointers, clearing each GPS directory's out-of-line values before unlinking it. */
function exif(m: Metadata, base: number, limit: number): void {
  if (m.text(base, 6) === 'Exif\0\0') base += 6;
  const order = m.text(base, 2);
  const le = order === 'II';
  const u16 = (at: number) => m.view.getUint16(at, le);
  const u32 = (at: number) => m.view.getUint32(at, le);
  m.check(base + 8 <= limit && (le || order === 'MM') && u16(base + 2) === 42);
  const seen = new Set<number>();
  const walk = (offset: number, isGps: boolean, depth: number): void => {
    if (!offset) return;
    const start = base + offset;
    m.check(depth < 24 && !seen.has(start) && offset >= 8 && start + 2 <= limit);
    seen.add(start);
    const count = u16(start);
    const end = start + 2 + 12 * count;
    m.check(end + 4 <= limit);
    for (let p = start + 2; p < end; p += 12) {
      const key = u16(p);
      if (isGps) {
        const bytes = tiffWidth(u16(p + 2)) * u32(p + 4);
        m.check(Number.isFinite(bytes));
        if (bytes > 4) {
          const data = base + u32(p + 8);
          m.check(data >= base + 8 && data + bytes <= limit);
          m.erase(data, data + bytes);
        }
      } else if (key === 0x8825 || key === 0x8769 || key === 0xa005) {
        m.check(u16(p + 2) === 4 && u32(p + 4) === 1);
        walk(u32(p + 8), key === 0x8825, depth + 1);
        if (key === 0x8825) m.erase(p, p + 12);
      } else if (key === 700) {
        // XML packet stored as a TIFF tag.
        const data = base + u32(p + 8);
        const size = u32(p + 4);
        m.check(data + size <= limit);
        m.xml(data, data + size);
      }
    }
    walk(u32(end), isGps, depth + 1);
    if (isGps) m.erase(start, end + 4);
  };
  walk(u32(base + 4), false, 0);
}

const LONG_XMP = 'http://ns.adobe.com/xmp/extension/\0';

/** Consecutive segments that carry on the same long XMP packet, each where the one before stopped. */
class LongXmp {
  private pieces: Span[] = [];
  private id = '';
  private next = 0;
  private readonly m: Metadata;

  constructor(m: Metadata) {
    this.m = m;
  }

  add(from: number, end: number): void {
    const m: Metadata = this.m;
    const id = from + LONG_XMP.length;
    const body = id + 40;
    m.check(body <= end);
    const name = m.text(id, 32);
    const offset = m.view.getUint32(id + 36);
    if (name !== this.id || offset !== this.next) this.flush();
    this.id = name;
    this.next = offset + end - body;
    this.pieces.push({ from: body, end });
  }

  flush(): void {
    if (this.pieces.length) this.m.xmlAcross(this.pieces);
    this.pieces = [];
    this.id = '';
  }
}

function jpeg(m: Metadata): void {
  const long = new LongXmp(m);
  for (let pos = 2; pos < m.bytes.length;) {
    m.check(m.bytes[pos] === 255);
    while (m.bytes[pos] === 255) pos++;
    const marker = m.bytes[pos++]!;
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    const size = m.view.getUint16(pos);
    m.check(size >= 2 && pos + size <= m.bytes.length);
    if (marker === 0xe1 && m.text(pos + 2, LONG_XMP.length) === LONG_XMP) long.add(pos + 2, pos + size);
    else {
      long.flush();
      if (marker === 0xe1) {
        if (m.text(pos + 2, 6) === 'Exif\0\0') exif(m, pos + 2, pos + size);
        else m.xml(pos + 2, pos + size);
      }
    }
    pos += size;
  }
  long.flush();
}

/** Strip opaque compressed location profiles as a whole. Ancillary padding keeps all other chunks in place. */
function png(m: Metadata): void {
  for (let pos = 8; pos < m.bytes.length;) {
    const tag = m.text(pos + 4, 4);
    const start = pos + 8;
    const end = start + m.view.getUint32(pos);
    m.check(end + 4 <= m.bytes.length);
    if (tag === 'IEND') break;
    if (tag === 'eXIf' || tag === 'tEXt' || tag === 'iTXt' || tag === 'zTXt') {
      const key = m.text(start, Math.min(end - start, 80)).split('\0')[0]!;
      const compressed = tag === 'zTXt' || (tag === 'iTXt' && m.bytes[start + key.length + 1] === 1);
      const previous = m.changed;
      m.changed = false;
      if (tag === 'eXIf') exif(m, start, end);
      else if (/gps|location|^raw profile type (exif|xmp|app1)/i.test(key) || (compressed && /xmp|exif/i.test(key))) {
        m.bytes.set([112, 97, 68, 100], pos + 4); // private ancillary paDd
        m.erase(start, end);
      } else if (!compressed) m.xml(start, end);
      if (m.changed) m.checksum(pos + 4, end, end);
      m.changed ||= previous;
    }
    pos = end + 4;
  }
}

function webp(m: Metadata): void {
  for (let pos = 12; pos + 8 <= m.bytes.length;) {
    const tag = m.text(pos, 4);
    const length = m.view.getUint32(pos + 4, true);
    const start = pos + 8;
    const end = start + length;
    m.check(end <= m.bytes.length);
    if (tag === 'EXIF') exif(m, start, end);
    if (tag === 'XMP ') m.xml(start, end);
    pos = end + (length & 1);
  }
}

/** Walk GIF data sub-blocks. Leave animation timing, loops, color tables and compressed pixels intact. */
function gif(m: Metadata): void {
  const colors = (flag: number) => flag & 128 ? 3 * (2 << (flag & 7)) : 0;
  let pos = 13 + colors(m.bytes[10]!);
  while (pos < m.bytes.length) {
    const code = m.bytes[pos++]!;
    if (code === 0x3b) break;
    m.check(code === 0x21 || code === 0x2c);
    const extension = code === 0x21 ? m.bytes[pos++] : undefined;
    if (code === 0x2c) pos += 10 + colors(m.bytes[pos + 8]!);
    const xmp = extension === 255 && m.text(pos, 12) === '\u000bXMP DataXMP' ? pos + 12 : 0;
    const blocks: Span[] = [];
    while (pos < m.bytes.length) {
      const count = m.bytes[pos++]!;
      if (!count) break;
      m.check(pos + count <= m.bytes.length);
      if (pos > xmp) blocks.push({ from: pos, end: pos + count });
      if (extension === 254) m.xml(pos, pos + count);
      pos += count;
    }
    if (!xmp) continue;
    // Most writers put the packet down as plain text and end it with bytes that lead any reader of
    // sub-blocks to its end. Only a packet really cut into full sub-blocks has lengths inside it.
    if (m.bytes[xmp] === 255 && m.bytes[xmp + 1] !== 254) m.xmlAcross(blocks);
    else m.xml(xmp, pos);
  }
}

export async function withoutCoordinates(input: Blob): Promise<Blob> {
  const data = new Uint8Array(await input.arrayBuffer());
  const m: Metadata = new Metadata(data);
  const magic = m.text(0, 12);
  if (data[0] === 137 && magic.slice(1, 4) === 'PNG') png(m);
  else if (data[0] === 255 && data[1] === 216) jpeg(m);
  else if (magic.startsWith('GIF8')) gif(m);
  else if (magic.startsWith('RIFF') && magic.endsWith('WEBP')) webp(m);
  else if (magic.slice(4, 8) === 'ftyp' || m.view.getUint32(0) === 0x1a45dfa3 || input.type.startsWith('video/')) cleanMovie(m);
  else if (input.type !== 'image/svg+xml' || !/^\s*(?:<\?xml|<svg|<!--)/i.test(m.text(0, 128))) {
    throw new Error('Unsupported picture container.');
  } else m.xml(0, data.length);
  return m.changed ? new Blob([data], { type: input.type }) : input;
}
