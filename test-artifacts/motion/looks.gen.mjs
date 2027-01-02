#!/usr/bin/env node
// Rebuilds a Motion film that is still at the looks stage: first-looks.json lists four looks and three of them have
// their frames' code. Look 2's last frame throws, and look 4 has no code yet, so the page shows both of those states.
// There is no film/script and no scenes.json: the page shows the looks over the empty stage.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, 'looks');
const cli = join(here, '..', '..', 'artifact-types', 'motion', 'scripts', 'cli.mjs');
if (!existsSync(cli)) {
  console.error('No Motion CLI yet: run npm run build first.');
  process.exit(1);
}

const looks = {
  v: 1,
  width: 1280,
  height: 720,
  lang: 'en',
  looks: [
    {
      name: 'Paper harbor',
      say: 'Folded boats carry each new order',
      stills: [
        { note: 'Paper creases softly', what: 'A blank sheet folds itself into a boat.' },
        { note: 'Water laps', what: 'Boats line up along the quay.' },
        { note: 'A bell rings', what: 'One boat glows as an order lands.' },
        { note: 'Calm hum', what: 'The harbor settles, every boat moored.' },
      ],
    },
    {
      name: 'Night ledger',
      say: 'Numbers light up a dark ledger',
      stills: [
        { note: 'Pen scratches', what: 'A dark page fills with columns.' },
        { note: 'Ticks speed up', what: 'Totals climb row by row.' },
        { note: 'One low note', what: 'A single figure turns amber.' },
        { note: 'Silence', what: 'The ledger closes on the logo.' },
      ],
    },
    {
      name: 'Thousand tiles',
      say: 'A wall of tiles flips to the product',
      stills: [
        { note: 'Clatter ripples', what: 'Hundreds of tiles flip in a wave.' },
        { note: 'Rhythm locks in', what: 'The tiles form the dashboard.' },
        { note: 'Snare hit', what: 'One tile pops forward, enlarged.' },
        { note: 'Ring out', what: 'The wall settles into the name.' },
      ],
    },
    {
      name: 'Glass city',
      say: 'Screens rise like towers of glass',
      stills: [
        { note: 'Wind', what: 'Glass slabs rise from the floor.' },
        { note: 'Hum', what: 'Each slab shows a screen.' },
        { note: 'Chime', what: 'Light runs across the skyline.' },
        { note: 'Fade', what: 'The towers fold into the logo.' },
      ],
    },
  ],
};

// Each look's file is the body of a function that returns its five frames as HTML.
const helpers = `const frame = (bg, body) => \`<section style="position:absolute;inset:0;background:\${bg};overflow:hidden">\${body}</section>\`;
const words = (text, x, y, size, ink) => \`<div style="position:absolute;left:\${x}px;top:\${y}px;font:700 \${size}px var(--sans, system-ui);color:\${ink}">\${text}</div>\`;
const circled = (box, ink) => \`<i style="position:absolute;left:\${box.x - 30}px;top:\${box.y - 30}px;width:\${box.w + 60}px;height:\${box.h + 60}px;border:6px solid \${ink};border-radius:50%;transform:rotate(3deg)"></i>\`;
`;

const harbor = `${helpers}
const boat = (x, y, s, ink) => \`<div style="position:absolute;left:\${x}px;top:\${y}px;width:\${s}px;height:\${s * 0.45}px;background:\${ink};clip-path:polygon(0 0,100% 0,80% 100%,20% 100%)"></div>\`;
const water = '<div style="position:absolute;left:0;right:0;bottom:0;height:220px;background:#a8c5da"></div>';
const best = frame('#f4efe6', water + boat(420, 380, 440, '#ffffff') + words('Every order, afloat', 120, 120, 72, '#1d3557'));
const boards = [0, 1, 2, 3].map((n) =>
  frame('#f4efe6', water + [0, 1, 2, 3, 4].slice(0, n + 1).map((i) => boat(120 + i * 220, 420, 160, i === 2 && n >= 2 ? '#e76f51' : '#ffffff')).join('') +
    (n === 2 ? circled({ x: 560, y: 420, w: 160, h: 72 }, '#c2410c') : '')));
return [best, ...boards];`;

const ledger = `${helpers}
const row = (i, lit) => words(String(1200 + i * 375), 760, 140 + i * 90, 48, lit ? '#f4a261' : '#e9eef2');
const best = frame('#0f1720', [0, 1, 2, 3, 4].map((i) => row(i, i === 3)).join('') + words('The night the numbers woke', 100, 560, 56, '#e9eef2'));
const boards = [0, 1, 2].map((n) => frame('#0f1720', [0, 1, 2, 3, 4].slice(0, n + 2).map((i) => row(i, n === 2 && i === 3)).join('') +
  (n === 2 ? circled({ x: 760, y: 410, w: 140, h: 60 }, '#f4a261') : '')));
// The last frame refers to something that isn't there, so the page shows it couldn't be drawn.
return [best, ...boards, missingFrame()];`;

const tiles = `${helpers}
const grid = (lit) => Array.from({ length: 96 }, (_, i) => {
  const x = (i % 16) * 80, y = Math.floor(i / 16) * 120;
  const on = lit.includes(i);
  return \`<div style="position:absolute;left:\${x + 4}px;top:\${y + 4}px;width:72px;height:112px;background:\${on ? '#2a9d8f' : '#264653'}"></div>\`;
}).join('');
const best = frame('#1b2a33', grid([20, 21, 22, 36, 37, 38, 52, 53, 54]) + words('Built tile by tile', 420, 600, 64, '#ffffff'));
const boards = [[], [1, 2, 3, 4, 5], [36, 37, 38], [20, 21, 22, 36, 37, 38, 52, 53, 54]].map((lit, n) =>
  frame('#1b2a33', grid(lit) + (n === 2 ? circled({ x: 320, y: 360, w: 240, h: 120 }, '#e9c46a') : '')));
return [best, ...boards];`;

const docs = {
  'film/meta': { v: 1, title: 'Looks before the film' },
  'modules/first-looks.json': { kind: 'json', text: JSON.stringify(looks) },
  'modules/first-look-1.txt': { kind: 'text', text: harbor },
  'modules/first-look-2.txt': { kind: 'text', text: ledger },
  'modules/first-look-3.txt': { kind: 'text', text: tiles },
};

const db = join(root, 'db');
rmSync(db, { recursive: true, force: true });
for (const [doc, data] of Object.entries(docs)) {
  const file = join(db, doc + '.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data) + '\n');
}

process.exitCode = spawnSync(process.execPath, [cli, 'check', root], { stdio: 'inherit' }).status ?? 1;
