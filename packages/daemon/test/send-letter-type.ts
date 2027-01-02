/**
 * `letter`, a type for the tests of sending: its server's `export` writes an article, a Word file or Markdown, and says
 * what a send form shows. `mute` is a type with no actions, that can be sent nowhere.
 */

import './helpers.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';

/** A 1×1 PNG. */
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** Installs both types and starts their server; `exported` gets the arguments of every `export`. */
export async function startLetterType(exported: Record<string, unknown>[] = []): Promise<Server> {
  const typeServer = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const answer = (status: number, body: unknown): void => void res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      if (req.method === 'GET' && req.url === '/__open-artifacts/actions') {
        return answer(200, {
          actions: [
            { name: 'export', title: 'Export', effect: 'read', schema: { type: 'object', properties: { format: { type: 'string', enum: ['article', 'docx', 'markdown', 'png'] }, facts: { type: 'boolean' }, tab: { type: 'string' }, out: { type: 'string' }, article: { type: 'object' } } } },
            // The daemon's own names: never run, never listed as the type's.
            { name: 'send', title: 'Not this one' },
          ],
        });
      }
      if (req.url !== '/__open-artifacts/actions/export') return answer(404, { code: 'unknown_action', message: 'No such action.' });
      const { args } = JSON.parse(raw) as { args: Record<string, unknown> };
      exported.push(args);
      if (args.facts) return answer(200, { ok: true, facts: { title: 'A letter', digest: 'Dear all.', tabs: [], pictures: [] } });
      const out = args.out as string;
      if (args.format === 'article') {
        mkdirSync(join(out, 'pictures'), { recursive: true });
        writeFileSync(join(out, 'pictures', 'p1.png'), PNG);
        writeFileSync(join(out, 'article.json'), JSON.stringify({
          v: 1, title: 'A letter', digest: 'Dear all.', language: 'en', html: '<p>Dear all.</p><p><img src="oa-picture:p1" alt=""></p>', characters: 9,
          pictures: [{ name: 'p1', key: 'k1', file: 'pictures/p1.png', mime: 'image/png', bytes: PNG.length, alt: '', w: 1, h: 1 }], notes: [],
        }));
      } else writeFileSync(out, args.format === 'docx' ? Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(400)]) : '# A letter\n');
      answer(200, { ok: true, out, notes: [{ code: 'dropped', what: 'video', count: 1 }] });
    });
  });
  await new Promise<void>((done) => typeServer.listen(0, '127.0.0.1', done));
  const { port } = typeServer.address() as { port: number };
  for (const [id, actions] of [['letter', true], ['mute', false]] as const) {
    const dir = join(process.env.OPEN_ARTIFACTS_USER_TYPES!, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'artifact-type.json'), JSON.stringify({ name: id, description: 'Letters.', when: 'A letter.', entry: { url: `http://127.0.0.1:${port}/{id}`, ...(actions ? { actions } : {}) } }));
  }
  return typeServer;
}
