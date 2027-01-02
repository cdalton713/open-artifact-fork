import fs from 'node:fs';
import path from 'node:path';
import { boardShown } from './editor.mjs';
import { tmpDir } from './target.mjs';

const query = selector => `document.querySelector(${JSON.stringify(selector)})`;

export async function openWhiteboard(browser, run, t, items, ready, options = {}) {
  const folder = tmpDir('wb-edit');
  const file = key => path.join(folder, 'db', key + '.json');
  const put = (key, value) => {
    fs.mkdirSync(path.dirname(file(key)), { recursive: true });
    fs.writeFileSync(file(key), JSON.stringify(value));
  };
  const get = key => JSON.parse(fs.readFileSync(file(key), 'utf8'));
  put('board/meta', { v: 1, title: 'Design review', order: Object.keys(items) });
  if (options.pages) put('board/pages', { pages: options.pages });
  for (const [sequence, step] of Object.entries(options.layout ?? {})) put('layout/' + sequence, step);
  for (const [id, item] of Object.entries(items)) put('elements/' + id, item);
  for (const [id, contentType, bytes] of options.blobs ?? []) {
    fs.mkdirSync(path.join(folder, '_blobs'), { recursive: true });
    fs.writeFileSync(path.join(folder, '_blobs', id), bytes);
    fs.writeFileSync(path.join(folder, '_blobs', id + '.json'), JSON.stringify({ name: id, contentType, bytes: bytes.length }));
  }
  const { url } = await run.json(['open', folder, '--type', 'whiteboard', '--json']);
  const entry = new URL(url);
  entry.searchParams.set('open_artifacts_bench', '1');
  if (options.lang) entry.searchParams.set('lang', options.lang);
  if (options.meeting) entry.searchParams.set('meeting', '1');
  let page;
  t.after(async () => {
    await page?.close();
    await run.run(['stop', folder]);
  });
  if (options.tweaks) entry.searchParams.set('tweaks', '1');
  page = await browser.load(entry.href, { ready: boardShown(query(ready)), beforeLoad: options.beforeLoad });
  return { page, get, put, item: id => get('elements/' + id), folder, entry };
}
