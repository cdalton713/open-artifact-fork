// Pages with something on them, for suites that need an artifact and do not care what it says: a trip, a recipe (in
// Chinese), a launch plan, a birdwatcher's notes, a garden, a workshop, a reading log. Each is one HTML file in
// fixtures/sample-pages/ that asks for nothing outside itself, has its own look (light, dark or both) and something to
// press, so what a suite puts through the platform is a page like those people make. Suites use different ones.
// sample-pages.test.mjs opens every one in Chrome.
import fs from 'node:fs';
import path from 'node:path';
import { fixtures } from './target.mjs';

const DIR = path.join(fixtures, 'sample-pages');

/** The pages' names: a file of fixtures/sample-pages/ each, without `.html`. */
export const SAMPLE_PAGES = fs.readdirSync(DIR).filter(name => name.endsWith('.html')).map(name => name.slice(0, -'.html'.length)).sort();

/** The HTML of the page `name`. */
export function samplePage(name) {
  if (!SAMPLE_PAGES.includes(name)) throw new Error(`no sample page ${name} (there are ${SAMPLE_PAGES.join(', ')})`);
  return fs.readFileSync(path.join(DIR, `${name}.html`), 'utf8');
}

/**
 * Writes a static user type `note` into the types folder `types` (OPEN_ARTIFACTS_USER_TYPES), whose artifacts start as
 * the page `name`: an artifact that needs no type server and no built type. Returns the type's folder.
 */
export function writeNoteType(types, name) {
  const dir = path.join(types, 'note');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'artifact-type.json'), JSON.stringify({ name: 'Note', description: 'A one-page note as a local HTML file.', when: 'The person wants a short note.' }));
  fs.writeFileSync(path.join(dir, 'index.html'), samplePage(name));
  return dir;
}
