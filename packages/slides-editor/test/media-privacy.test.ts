import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { crc32 } from 'node:zlib';
import { withoutCoordinates } from '../src/lib/media-privacy.ts';
import { pictureEdge } from '../src/lib/picture-size.ts';

const encoded = (s: string) => new TextEncoder().encode(s);
const join = (...parts: (Uint8Array | string)[]) => Uint8Array.from(Buffer.concat(parts.map(v => typeof v === 'string' ? encoded(v) : v)));
const size = (n: number) => Uint8Array.of(n >>> 24, n >>> 16, n >>> 8, n);
const clean = async (type: string, data: Uint8Array<ArrayBuffer>) => {
  const result = await withoutCoordinates(new Blob([data], { type }));
  assert.equal(result.type, type);
  assert.equal(result.size, data.length);
  return Buffer.from(await result.arrayBuffer());
};

describe('picture preparation', () => {
  it('preserves detail in narrow captures within a bounded long edge', () => {
    assert.equal(pictureEdge(3000, 3000), 2560);
    assert.equal(pictureEdge(12000, 120), 8192);
    assert.equal(pictureEdge(120, 12000), 8192);
    assert.equal(pictureEdge(3000, 400), Math.floor(2560 * Math.sqrt(5.625)));
  });

  const exif = (little: boolean) => {
    const b = new Uint8Array(90);
    const view = new DataView(b.buffer);
    b.set(encoded(little ? 'II' : 'MM'));
    const word = (at: number, value: number) => view.setUint16(at, value, little);
    const long = (at: number, value: number) => view.setUint32(at, value, little);
    word(2, 42); long(4, 8); word(8, 2);
    word(10, 274); word(12, 3); long(14, 1); word(18, 6);
    word(22, 0x8825); word(24, 4); long(26, 1); long(30, 40);
    word(40, 1); word(42, 2); word(44, 5); long(46, 3); long(50, 60);
    b.fill(7, 60, 84);
    return b;
  };
  const jpeg = (payload: Uint8Array) => join(Uint8Array.of(255, 216, 255, 225), size(payload.length + 2).slice(2), payload, Uint8Array.of(255, 217));

  for (const little of [true, false]) it(`clears GPS values but preserves orientation (${little ? 'II' : 'MM'})`, async () => {
    const source = jpeg(join('Exif\0\0', exif(little)));
    const result = await clean('image/jpeg', source);
    assert.equal(little ? result.readUInt16LE(30) : result.readUInt16BE(30), 6);
    assert.deepEqual(result.subarray(72, 96), Buffer.alloc(24));
  });

  const xml = '<rdf:Description dc:title="\u96ea" exif:GPSLatitude="private"><exif:GPSAltitude>hidden</exif:GPSAltitude></rdf:Description>';
  it('fixes the checksum of an edited PNG without touching its data chunks', async () => {
    const chunk = (tag: string, value: string) => join(size(encoded(value).length), tag, value, size(crc32(tag + value)));
    const text = chunk('iTXt', 'XML:com.adobe.xmp\0\0\0\0\0' + xml);
    const payload = chunk('IDAT', 'GPSLatitude="unchanged"');
    const result = await clean('image/png', join(Uint8Array.of(137), 'PNG\r\n\x1a\n', text, payload, chunk('IEND', '')));
    assert.ok(result.includes('\u96ea') && result.includes('unchanged'));
    assert.ok(!result.includes('private') && !result.includes('hidden'));
    assert.equal(result.readUInt32BE(text.length + 4), crc32(result.subarray(12, text.length + 4)));
  });
  it('honors padded WebP chunks and preserves animation and unrelated metadata', async () => {
    const xmp = encoded(xml);
    const chunk = join('XMP ', size(xmp.length).reverse(), xmp, new Uint8Array(xmp.length % 2));
    const info = join('WEBP', 'ANIM', size(3).reverse(), 'ABC\0', chunk);
    const result = await clean('image/webp', join('RIFF', size(info.length).reverse(), info));
    assert.ok(result.includes('ABC') && result.includes('\u96ea') && !result.includes('hidden') && !result.includes('private'));
  });
  it('requests a fresh render for incomplete EXIF data or a mislabelled image', async () => {
    await assert.rejects(clean('image/jpeg', jpeg(join('Exif\0\0', exif(true).slice(0, 65)))));
    await assert.rejects(clean('image/png', join(size(12), 'ftypavif')));
    await assert.rejects(clean('image/jpeg', jpeg(encoded('<ns:GPSLatitude>42'))));
  });
  it('reads a long XMP packet across the segments it is cut into', async () => {
    const packet = encoded('<rdf:Description dc:title="harbour" exif:GPSLatitude="12,34.5N"/>');
    const cut = Buffer.from(packet).indexOf('34.5N');
    const part = (id: string, from: number, end: number) => {
      const body = join('http://ns.adobe.com/xmp/extension/\0', id.repeat(32), size(packet.length), size(from), packet.slice(from, end));
      return join(Uint8Array.of(255, 225), size(body.length + 2).slice(2), body);
    };
    const picture = (...parts: Uint8Array[]) => join(Uint8Array.of(255, 216), ...parts, Uint8Array.of(255, 217));
    const result = await clean('image/jpeg', picture(part('a', 0, cut), part('a', cut, packet.length)));
    assert.ok(result.includes('harbour') && !result.includes('12,') && !result.includes('34.5N'));
    await assert.rejects(clean('image/jpeg', picture(part('a', 0, cut), part('b', cut, packet.length))));
    await assert.rejects(clean('image/jpeg', picture(part('a', 0, cut), part('a', cut + 1, packet.length))));
  });
  it('clears a position in a GIF, whether its XMP is cut into sub-blocks or not', async () => {
    const start = '<rdf:Description dc:title="harbour" ';
    const packet = encoded(`${start.padEnd(234)}exif:GPSLatitude="12,34.5N"/>`);
    assert.equal(Buffer.from(packet).indexOf('34.5N'), 255);
    const picture = (...data: Uint8Array[]) => join('GIF89a', Uint8Array.of(1, 0, 1, 0, 0, 0, 0), Uint8Array.of(33, 255, 11), 'XMP DataXMP', ...data, Uint8Array.of(59));
    const blocks = picture(Uint8Array.of(255), packet.slice(0, 255), Uint8Array.of(packet.length - 255), packet.slice(255), Uint8Array.of(0));
    const trailer = Uint8Array.from({ length: 258 }, (_, i) => i === 0 ? 1 : Math.max(0, 256 - i));
    for (const source of [blocks, picture(packet, trailer)]) {
      const result = await clean('image/gif', source);
      assert.ok(result.includes('harbour') && !result.includes('12,') && !result.includes('34.5N'));
      assert.equal(result.at(-1), 59);
    }
  });
  it('passes through a GIF with timing and pixel data', async () => {
    const gif = new Blob([Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')], { type: 'image/gif' });
    assert.equal(await withoutCoordinates(gif), gif);
  });
});

describe('movie preparation', () => {
  function atom(key: string | Uint8Array, ...data: (Uint8Array | string)[]) {
    const part = join(key, ...data);
    return join(size(part.length + 4), part);
  }
  it('matches QuickTime keys in either order and leaves sample bytes untouched', async () => {
    const keys = atom('keys', size(0), size(2), atom('mdta', 'com.apple.quicktime.location.ISO6709'), atom('mdta', 'comment'));
    const values = atom('ilst', atom(size(1), atom('data', 'secret')), atom(size(2), atom('data', 'author note')));
    const file = join(atom('ftyp', 'isom'), atom('moov', atom('meta', size(0), values, keys), atom('udta', atom('loci', 'private'))), atom('mdat', 'gps="unchanged"'));
    const result = await clean('video/mp4', file);
    assert.ok(!result.includes('secret') && !result.includes('private'));
    assert.ok(result.includes('author note') && result.includes('unchanged'));
  });
  it('clears both text and binary position fields in a WebM tag', async () => {
    function tag(id: string, value: string | Uint8Array) {
      return join(Buffer.from(id, 'hex'), Uint8Array.of(128 + value.length), value);
    }
    const tags = join(tag('67c8', join(tag('45a3', 'LOCATION'), tag('4487', 'secret'), tag('4485', 'private'))), tag('67c8', join(tag('45a3', 'TITLE'), tag('4487', 'harbour'))));
    const result = await clean('video/webm', join(tag('1a45dfa3', ''), tag('18538067', tag('1254c367', tag('7373', tags)))));
    assert.ok(!result.includes('secret') && !result.includes('private'));
    assert.ok(result.includes('harbour'));
  });
  it('takes a recording in any number of fragments', async () => {
    const start = atom('ftyp', 'isom');
    const fragments = new Uint8Array(300_000 * 8);
    const fragment = atom('moof');
    for (let at = 0; at < fragments.length; at += 8) fragments.set(fragment, at);
    const movie = new Blob([start, fragments], { type: 'video/mp4' });
    assert.equal(await withoutCoordinates(movie), movie);
  });
  it('refuses a corrupt atom length', async () => {
    await assert.rejects(clean('video/quicktime', join(size(900), 'moov')));
  });
});
