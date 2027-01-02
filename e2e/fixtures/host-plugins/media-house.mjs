// The site's own source for the Node and Worker tests: every picture it makes is a 3×2 PNG (the fake vendor's are 4×4,
// so a page can tell who made its picture), every sound effect a silent WAV of the length asked (half a second when
// none is), and when `out` is set, each call is appended as JSON to that file, for the test to read what the
// site gave it. It also lists video, which a site never makes: the host warns at its start and refuses each call.
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import zlib from 'node:zlib';

/** `seconds` of silence as a WAV, 16-bit mono at 8 kHz (a browser plays it; its length is in its header). */
export function wavOf(seconds) {
  const rate = 8000;
  const data = Math.round(seconds * rate) * 2;
  const out = Buffer.alloc(44 + data);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + data, 4);
  out.write('WAVE', 8);
  out.write('fmt ', 12);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(data, 40);
  return out;
}

/** A solid PNG of `w`×`h`. */
export function pngOf(w, h, rgb = [201, 100, 66]) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const row = Buffer.from([0, ...Array.from({ length: w }, () => rgb).flat()]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export default {
  id: 'media-house',
  apiVersion: 1,
  name: 'House pictures',
  version: '1.0.0',
  config: { out: { type: 'string' } },
  media: {
    label: 'House pictures',
    kinds: ['image', 'sfx', 'video'],
    image: { references: false, maxCount: 1 },
    sfx: { loop: false, seconds: { min: 0.5, max: 5 }, maxCount: 1 },
    perHour: { image: 5, sfx: 1 },
    create(input, ctx) {
      if (ctx.config.out) fs.appendFileSync(ctx.config.out, `${JSON.stringify(input)}\n`);
      if (input.request.kind === 'sfx') return { files: [{ mime: 'audio/wav', bytes: new Uint8Array(wavOf(input.request.seconds ?? 0.5)), n: 1 }], model: 'house-chime' };
      return { files: [{ mime: 'image/png', bytes: new Uint8Array(pngOf(3, 2)) }], model: 'house-1' };
    },
  },
};
