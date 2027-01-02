// A design canvas with one phone screen, for the suites that open a single screen of a canvas (`#preview-phone`,
// `#play-phone`).
import fs from 'node:fs';
import path from 'node:path';
import { copyFixture } from './target.mjs';

/** The design fixture in `root`, with a phone screen, Checkout, that links to its Main artboard. */
export function checkoutCanvas(root) {
  copyFixture('design', root);
  const file = path.join(root, 'project', 'canvas.json');
  const canvas = JSON.parse(fs.readFileSync(file, 'utf8'));
  canvas.boards['Phone.dc.html'] = { x: 960, y: 0, w: 390, h: 844, radius: 40, is_interactive: true };
  canvas.order.push('Phone.dc.html');
  fs.writeFileSync(file, JSON.stringify(canvas));
  const source = fs.readFileSync(path.join(root, 'project', 'Main.dc.html'), 'utf8');
  fs.writeFileSync(path.join(root, 'project', 'Phone.dc.html'), source.replace('>Smoke canvas</h1>', '>Checkout</h1><a href="Main.dc.html">Pay now</a>'));
}
