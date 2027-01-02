/**
 * Pure-Node generator for the built-in PWA PNG icons (`dist/daemon/shell/pwa/*.png`).
 *
 * Draws the Open Artifacts mark (two tilted rounded sheets in brand blue with an amber dot, matching
 * `plugins/codex/assets/icon.svg` and `apps/desktop/scripts/placeholder-icon.ts`) into PNG buffers using only
 * `node:zlib` so no binary icon files are committed to the repository.
 */
import { deflateSync } from 'node:zlib';

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc32(bytes: Uint8Array): number {
  let c = -1;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

/** Encodes an RGBA pixel buffer as a PNG file. */
export function encodePng(width: number, height: number, rgba: Buffer): Buffer {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    rows[y * (width * 4 + 1)] = 0;
    rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const inRounded = (x: number, y: number, x0: number, y0: number, x1: number, y1: number, r: number): boolean => {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};

const roundedDistance = (x: number, y: number, cx: number, cy: number, hw: number, hh: number, r: number, deg = 0): number => {
  const a = (deg * Math.PI) / 180;
  const dx = x - cx;
  const dy = y - cy;
  const qx = Math.abs(dx * Math.cos(a) + dy * Math.sin(a)) - (hw - r);
  const qy = Math.abs(-dx * Math.sin(a) + dy * Math.cos(a)) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};

const rgb = (hex: string): [number, number, number] => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

const LOOK = {
  paper: rgb('#ffffff'),
  edge: rgb('#d9dee7'),
  line: rgb('#2f5bb7'),
  back: rgb('#e4ecfb'),
  front: rgb('#ffffff'),
  dot: rgb('#ffb547'),
};

function markColor(u: number, v: number): [number, number, number] {
  if (Math.hypot(u - 14.25, v - 13.5) <= 1.5) return LOOK.dot;
  const front = roundedDistance(u, v, 14.25, 13.5, 5.25, 6.75, 2.75, 8);
  if (Math.abs(front) <= 0.875) return LOOK.line;
  if (front < 0) return LOOK.front;
  const back = roundedDistance(u, v, 9.75, 10.5, 5.25, 6.75, 2.75, -10);
  if (Math.abs(back) <= 0.875) return LOOK.line;
  if (back < 0) return LOOK.back;
  return LOOK.paper;
}

/**
 * Draws the Open Artifacts icon as a square PNG.
 *
 * - `mode: 'any'`: rounded white square with a faint border on a transparent canvas;
 * - `mode: 'maskable'`: full-bleed white square with the mark sized inside the W3C 80% safe zone;
 * - `mode: 'apple'`: full-bleed white square (iOS applies its own squircle mask and turns alpha corners black).
 */
export function renderPwaIcon(size: number, mode: 'any' | 'maskable' | 'apple'): Buffer {
  const out = Buffer.alloc(size * size * 4);
  const samples = 2;
  const margin = mode === 'any' ? 0.06 : 0;
  const half = 0.5 - margin;
  const radius = mode === 'any' ? 0.22 * (2 * half) : 0;
  const edgeWidth = mode === 'any' ? Math.max(0.006 * 2 * half, 1 / size) : 0;
  // Number of 24-unit grid coordinates spanning the card width: larger number = smaller mark with more breathing room.
  const units = mode === 'maskable' ? 38 : mode === 'apple' ? 32 : 30;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const x = (px + (sx + 0.5) / samples) / size;
          const y = (py + (sy + 0.5) / samples) / size;
          if (mode === 'any' && !inRounded(x, y, margin, margin, 1 - margin, 1 - margin, radius)) continue;
          let color: [number, number, number];
          if (mode === 'any' && roundedDistance(x, y, 0.5, 0.5, half, half, radius) > -edgeWidth) {
            color = LOOK.edge;
          } else {
            const u = 12 + ((x - 0.5) / (2 * half)) * units;
            const v = 12 + ((y - 0.5) / (2 * half)) * units;
            color = markColor(u, v);
          }
          r += color[0];
          g += color[1];
          b += color[2];
          a += 1;
        }
      }
      const idx = (py * size + px) * 4;
      if (a) {
        out[idx] = Math.round(r / a);
        out[idx + 1] = Math.round(g / a);
        out[idx + 2] = Math.round(b / a);
      }
      out[idx + 3] = Math.round((255 * a) / (samples * samples));
    }
  }
  return encodePng(size, size, out);
}

/** Built-in PWA icon files under `dist/daemon/shell/pwa/`. */
export function buildPwaIcons(): Record<string, Buffer> {
  return {
    'pwa/icon-192.png': renderPwaIcon(192, 'any'),
    'pwa/icon-512.png': renderPwaIcon(512, 'any'),
    'pwa/icon-maskable-512.png': renderPwaIcon(512, 'maskable'),
    'pwa/apple-touch-icon.png': renderPwaIcon(180, 'apple'),
  };
}
