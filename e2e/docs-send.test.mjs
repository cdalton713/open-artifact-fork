// End-to-end test of sending a real doc to a WeChat Official Account: a real daemon from source, the built docs type
// (its own type server makes the article, Chrome the pictures) and the fake account of `lib/fake-send-services.mjs`.
// Everything is on this computer; no real service, account or key.
//
// One doc: a photo whose description has a `>` in it, a crop of it, an SVG upload, a chart and a link
// (`lib/docs-rig.mjs`). It goes the way a person sends it, from the command line, twice over: from an ordinary daemon,
// and from one confined to its workspace, whose type server may write nowhere else.
//
//  (a) The agent finds the account in the MCP tool description and the first read. `send <id>` shows the doc's facts.
//  (b) `send <id> --to official` makes a draft titled as the doc: all four pictures are there, each at an address the
//      account gave and a PNG or JPEG, no SVG and no placeholder left; the link's address is in the notes at the end;
//      the cover is the first picture; nothing is published.
//  (c) After a change, sending again replaces that draft; so does the whole doc (`--tab all`) once it has a second tab.
//  (d) A link to another WeChat article stays and one to WeChat's other pages goes to the list at the end; one to an
//      article that is gone, for which WeChat refuses the whole text, is sent as its words and address, and it says so.
//  (e) An agent, with nothing more allowed than a new install has, puts the doc in the drafts itself with a cover file, an
//      author, a summary and comments for followers only, then with a picture of the doc as the cover.
//  (f) Nothing the send made stays in the artifact's folder, and the secret is in nothing the daemon or the command said.
//
// Skipped (with the reason) without Chrome or before `npm run build`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { DOC_LINK, makePictureDoc, startDocsDaemon } from './lib/docs-rig.mjs';
import { startFakeSendServices } from './lib/fake-send-services.mjs';
import { png } from './lib/http.mjs';
import { browserOff, removeTmp, skipFor, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const skip = () => (browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : skipFor('docs'));

/** Every file under `folder`, by its path there. */
const filesOf = folder => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));

for (const [where, env] of [
  ['an ordinary daemon', {}],
  ['a daemon confined to its workspace', { OPEN_ARTIFACTS_WORKSPACE_FOLDERS_ONLY: '1' }],
]) {
  describe(`sending a doc to WeChat from ${where}`, { skip: skip() }, () => {
    const ctx = {};

    before(async () => {
      const root = tmpDir('docs-send');
      ctx.doc = path.join(root, 'work', 'pictures');
      await makePictureDoc(ctx.doc);
      ctx.services = await startFakeSendServices();
      ctx.wechat = ctx.services.wechat;
      ctx.daemon = await startDocsDaemon({ root: path.join(root, 'daemon'), work: path.dirname(ctx.doc), env: { ...ctx.services.env, ...env } });
      ctx.id = await ctx.daemon.adopt(ctx.doc);
      ctx.server = JSON.parse(fs.readFileSync(path.join(ctx.daemon.home, 'daemon.json'), 'utf8'));
      const record = fs.readFileSync(path.join(ctx.daemon.home, 'artifacts', `${ctx.id}.json`), 'utf8');
      assert.equal('workspaceDirectory' in JSON.parse(record), !!env.OPEN_ARTIFACTS_WORKSPACE_FOLDERS_ONLY, record);
      ctx.said = [await ctx.daemon.command(['send', 'targets', 'add', 'official', '--provider', 'wechat', '--set', `appId=${ctx.wechat.appId}`, '--set', `apiBase=${ctx.wechat.origin}`, '--secret-stdin'], ctx.wechat.appSecret)];
    }, { timeout: 60000 });

    after(async () => {
      await ctx.browser?.close();
      await ctx.daemon?.stop();
      await ctx.services?.close();
      removeTmp();
    });

    const send = async (...args) => {
      const said = await ctx.daemon.command(['send', ctx.id, ...args]);
      ctx.said.push(said);
      return said;
    };
    const pictures = html => [...html.matchAll(/<img\b[^>]*>/g)].map(([tag]) => ({ src: /\bsrc="([^"]*)"/.exec(tag)[1].replaceAll('&amp;', '&'), alt: /\balt="([^"]*)"/.exec(tag)?.[1] }));

    // Use the daemon of this test only. The connected account's name is not its provider id.
    const rpc = async (method, params) => {
      const { url, token } = ctx.server;
      const headers = {
        'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
        'X-Open-Artifacts-Harness': 'dsh', 'X-Open-Artifacts-Session': 'docs-send',
        'X-Open-Artifacts-Workspace': encodeURIComponent(path.dirname(ctx.doc)),
      };
      const response = await fetch(`${url}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      const { result, error } = await response.json();
      assert.equal(error, undefined, error?.message);
      return result;
    };
    const artifact = async args => {
      const answer = await rpc('tools/call', { name: 'Artifact', arguments: args });
      const said = answer.content[0].text;
      ctx.said.push(said);
      assert.equal(answer.isError, false, said);
      return JSON.parse(said);
    };

    it('帮我配一张图，然后发到微信公众号 — discover the draft destination before opening the doc', T, async () => {
      const { tools } = await rpc('tools/list', {});
      const description = tools.find(tool => tool.name === 'Artifact').description;
      assert.match(description, /微信公众号草稿箱/);
      assert.match(description, /send_targets/);
      const [tab] = Object.keys(JSON.parse(fs.readFileSync(path.join(ctx.doc, 'doc/doc.json'), 'utf8')).tabs);
      const record = await artifact({ action: 'read', url: `${ctx.server.url}/a/${ctx.id}#${tab}` });
      assert.equal(record.url, `open-artifacts://artifact/${ctx.id}`);
      ctx.url = record.url;
      assert.equal(record.actions, undefined, 'a read started the docs server');
      assert.match(record.send_hint, /name: "send", args: \{\}/);
      const accounts = record.send_targets.filter(target => target.provider === 'wechat');
      assert.equal(accounts.length, 1);
      const [account] = accounts;
      assert.deepEqual([account.ready, account.allowed, account.leaves], [true, true, 'draft']);
      assert.ok(account.supports.includes('cover'));
      assert.equal(ctx.wechat.requests.length, 0);
      ctx.account = account;
    });

    it('lists the doc’s facts and the account', T, async () => {
      const facts = JSON.parse(await send('--json'));
      assert.equal(facts.facts.title, 'Pictures');
      assert.deepEqual(facts.facts.tabs, [], 'a doc of one tab offers none to choose');
      assert.match(facts.facts.digest, /^Read the guide first\./);
      assert.ok(facts.facts.pictures.length >= 1, 'no picture to choose a cover from');
      const target = facts.targets.find(one => one.name === 'official');
      assert.equal(target?.ready, true, JSON.stringify(target));
      assert.equal(target.fields.find(field => field.name === 'comments')?.default, true);
    });

    it('makes a draft with every picture', T, async () => {
      const said = await send('--to', 'official');
      assert.match(said, /in the drafts of/);
      assert.equal(ctx.wechat.drafts.size, 1);
      const [[id, draft]] = ctx.wechat.drafts;
      ctx.draft = id;
      assert.equal(draft.title, 'Pictures');
      assert.equal(draft.need_open_comment, 1, 'comments are not on by default');
      const shown = pictures(draft.content);
      assert.deepEqual(shown.map(({ alt }) => alt), ['Photo &gt; &quot;drawing&quot;', 'Part', 'Drawn', 'Sales'], draft.content);
      for (const { src } of shown) {
        const bytes = ctx.wechat.pictures.get(src);
        assert.ok(bytes, `${src} is not an address the account gave`);
        assert.match(bytes.toString('hex', 0, 4), /^(?:89504e47|ffd8ff)/);
      }
      assert.equal(new Set(shown.map(({ src }) => src)).size, 4);
      assert.doesNotMatch(draft.content, /<svg|oa-picture:|data:/);
      assert.ok(draft.content.includes(DOC_LINK.replaceAll('&', '&amp;')), 'the link’s address is not in the notes');
      const cover = ctx.wechat.materials.get(draft.thumb_media_id);
      assert.deepEqual(cover.bytes, png([194, 86, 43], { width: 200, height: 200 }), 'the cover is not the first picture');
      assert.deepEqual([...new Set(ctx.wechat.requests.map(request => request.path.replace('/cgi-bin/', '')))].sort(), ['draft/add', 'material/add_material', 'media/uploadimg', 'stable_token']);
    });

    it('replaces the draft after a change, then with the whole doc of two tabs', T, async () => {
      const call = (name, args) => ctx.daemon.command(['artifact', JSON.stringify({ action: 'call', url: `open-artifacts://artifact/${ctx.id}`, name, args })]);
      await call('update', { call: { ref: { object: 'node', id: '' }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'blocks', from: { kind: 'inline', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A last word.' }] }] } } }] } } });
      // An account that lost its comments still gets the draft, and the command says so.
      ctx.wechat.state.comments = false;
      assert.match(await send('--to', 'official', '--title', 'Pictures again'), /Comments are off: this account cannot open them\./);
      ctx.wechat.state.comments = true;
      assert.equal(ctx.wechat.drafts.get(ctx.draft).need_open_comment, 0);
      assert.deepEqual([...ctx.wechat.drafts.keys()], [ctx.draft]);
      assert.equal(ctx.wechat.drafts.get(ctx.draft).title, 'Pictures again');
      assert.match(ctx.wechat.drafts.get(ctx.draft).content, /A last word\./);

      const file = path.join(path.dirname(ctx.doc), 'Second.md');
      fs.writeFileSync(file, '# Second\n\nMore to read.\n');
      await call('import', { file });
      assert.equal(JSON.parse(await send('--json')).facts.tabs.length, 2);
      const [first] = JSON.parse(await send('--json')).facts.tabs;
      assert.equal(JSON.parse(await send('--tab', first.id, '--json')).last.official?.title, 'Pictures again', 'the first tab lost its draft to the second one');
      await send('--to', 'official', '--tab', 'all');
      assert.deepEqual([...ctx.wechat.drafts.keys()], [ctx.draft]);
      const { content } = ctx.wechat.drafts.get(ctx.draft);
      assert.match(content, /Read the guide[\s\S]*A last word\.[\s\S]*More to read/);
      assert.equal(pictures(content).length, 4);
    });

    it('puts it in the drafts for an agent nobody gave more leave, with the cover, author and comments it says', T, async () => {
      const call = args => artifact({ action: 'call', url: ctx.url, name: 'send', args });
      assert.equal(JSON.parse(fs.readFileSync(path.join(ctx.daemon.home, 'settings.json'), 'utf8')).agentAccess, undefined, 'the person allowed something');
      const where = await call({});
      const target = where.targets.find(one => one.to === ctx.account.to);
      assert.deepEqual(target.fields.map(field => field.name), ctx.account.supports);
      assert.deepEqual([target.ready, target.allowed, target.leaves], [true, true, 'draft']);
      assert.match(where.pictures[0].ref, /^blob\/[0-9a-f]{32}$/);
      const cover = path.join(path.dirname(ctx.doc), 'cover.png');
      fs.writeFileSync(cover, png([20, 90, 160], { width: 900, height: 383 }));
      const sent = await call({ to: target.to, mode: 'new', title: 'By the agent', fields: { author: 'Lin', digest: 'In short.', cover, fansOnly: true } });
      assert.deepEqual([sent.error, sent.state], [undefined, 'draft']);
      const [id, draft] = [...ctx.wechat.drafts].find(([key]) => key !== ctx.draft);
      assert.deepEqual([draft.title, draft.author, draft.digest, draft.need_open_comment, draft.only_fans_can_comment], ['By the agent', 'Lin', 'In short.', 1, 1]);
      assert.deepEqual(ctx.wechat.materials.get(draft.thumb_media_id).bytes, fs.readFileSync(cover));
      assert.equal(pictures(draft.content).length, 4);
      assert.deepEqual(ctx.wechat.requests.filter(({ path: asked }) => /publish|sendall|mass/.test(asked)), [], 'something was published');
      // A picture of the doc as the cover, into the same draft; the author stays.
      assert.equal((await call({ to: target.to, fields: { cover: where.pictures[0].ref, comments: false } })).state, 'draft');
      const now = ctx.wechat.drafts.get(id);
      assert.deepEqual([now.author, now.need_open_comment, now.only_fans_can_comment], ['Lin', 0, 0]);
      assert.deepEqual(ctx.wechat.materials.get(now.thumb_media_id).bytes, png([194, 86, 43], { width: 200, height: 200 }));
      // The draft of the whole doc is another one, which the tests after this one go on with.
      ctx.wechat.removeDraft(id);
      assert.deepEqual([...ctx.wechat.drafts.keys()], [ctx.draft]);
    });

    it('sends a text that WeChat refuses for one of its links, with the addresses written out', T, async () => {
      const [first] = JSON.parse(await send('--json')).facts.tabs;
      const add = markdown => ctx.daemon.command(['artifact', JSON.stringify({ action: 'call', url: `open-artifacts://artifact/${ctx.id}`, name: 'update', args: { call: { ref: { object: 'node', id: first.id }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', source: { markdown } }] } } } })]);
      const content = () => ctx.wechat.drafts.get(ctx.draft).content;
      await add('[An article](https://mp.weixin.qq.com/s/there) and [the platform](https://mp.weixin.qq.com/).');
      assert.doesNotMatch(await send('--to', 'official', '--tab', 'all'), /link/);
      assert.match(content(), /<a href="https:\/\/mp\.weixin\.qq\.com\/s\/there"[^>]*>An article<\/a>/);
      assert.match(content(), /\[2\] the platform: https:\/\/mp\.weixin\.qq\.com\//, 'WeChat refuses a link to its other pages');
      await add('[A deleted article](https://mp.weixin.qq.com/s/gone).');
      assert.match(await send('--to', 'official', '--tab', 'all'), /link \(its address\) \(2\)/);
      assert.match(content(), /A deleted article <span[^>]*>\(https:\/\/mp\.weixin\.qq\.com\/s\/gone\)<\/span>/);
      assert.deepEqual([...ctx.wechat.drafts.keys()], [ctx.draft]);
    });

    it('leaves the table of contents out, keeps bold that opens on code, and draws the chart large', T, async () => {
      const [first] = JSON.parse(await send('--json')).facts.tabs;
      const markdown = ['## 目录', '', '```toc', '```', '', '- **`.step`（跨 CAD 工业交换格式）**：可带入其他软件，不过**不会携带历史树**，也无法导出为 `STEP`。'].join('\n');
      await ctx.daemon.command(['artifact', JSON.stringify({ action: 'call', url: `open-artifacts://artifact/${ctx.id}`, name: 'update', args: { call: { ref: { object: 'node', id: first.id }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', source: { markdown } }] } } } })]);
      await send('--to', 'official', '--tab', 'all');
      const { content } = ctx.wechat.drafts.get(ctx.draft);
      const words = content.replace(/<strong>/g, '[').replace(/<\/strong>/g, ']').replace(/<[^>]*>/g, '');
      assert.doesNotMatch(words, /目录|\*\*/);
      assert.match(words.replaceAll('][', ''), /\[\.step（跨 CAD 工业交换格式）\]：可带入其他软件，不过\[不会携带历史树\]，也无法导出为 STEP。/);
      const chart = ctx.wechat.pictures.get(pictures(content)[3].src);
      assert.equal(chart.readUInt32BE(16), 2160, 'the chart is not as wide as twice what WeChat shows');
    });

    it('keeps code as it is laid out and a wide table’s columns readable, both scrolling sideways on a phone', T, async () => {
      const [first] = JSON.parse(await send('--json')).facts.tabs;
      const markdown = ['```', 'part "Arm" {', '    outline = slot(from: [0, 0], to: [length, 0], width: 24)', '}', '```', '', '| Compared | Three.js | Blender | Industrial CAD | Builds |', '| --- | --- | --- | --- | --- |', '| Geometry | Triangle meshes and shaders | Polygon meshes | Exact surfaces and solids | WebAssembly |', '', '| Yes | No |', '| --- | --- |', '| 1 | 2 |'].join('\n');
      await ctx.daemon.command(['artifact', JSON.stringify({ action: 'call', url: `open-artifacts://artifact/${ctx.id}`, name: 'update', args: { call: { ref: { object: 'node', id: first.id }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', source: { markdown } }] } } } })]);
      await send('--to', 'official', '--tab', 'all');
      const { content } = ctx.wechat.drafts.get(ctx.draft);
      // The page the draft is read on: a phone's width, words set to both edges, letters set apart.
      ctx.browser = await launch({ width: 800, height: 900 });
      const html = `<!doctype html><main style="width:335px;text-align:justify;letter-spacing:.034em">${content.replace(/<img[^>]*>/g, '')}</main>`;
      const page = await ctx.browser.load(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, { ready: "!!document.querySelector('table')", settle: 0 });
      const seen = await page.evaluate(`(() => {
        const lines = (node) => { const range = document.createRange(); range.selectNodeContents(node); return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size; };
        const [wide, small] = document.querySelectorAll('table');
        const pre = document.querySelector('pre');
        return {
          page: document.querySelector('main').scrollWidth <= 335,
          code: { text: pre.innerText, align: getComputedStyle(pre).textAlign, scrolls: pre.scrollWidth > pre.clientWidth && getComputedStyle(pre).overflowX === 'auto' },
          wide: { scrolls: wide.parentElement.scrollWidth > wide.parentElement.clientWidth && getComputedStyle(wide.parentElement).overflowX === 'auto', head: [...wide.rows[0].cells].map(lines), word: lines(wide.rows[1].cells[4]) },
          small: { scrolls: small.parentElement.scrollWidth > small.parentElement.clientWidth },
        };
      })()`);
      assert.equal(seen.page, true, 'the whole page scrolls sideways');
      assert.deepEqual(seen.code, { text: 'part "Arm" {\n\u00a0\u00a0\u00a0\u00a0outline = slot(from: [0, 0], to: [length, 0], width: 24)\n}', align: 'left', scrolls: true });
      assert.deepEqual(seen.wide, { scrolls: true, head: [1, 1, 1, 2, 1], word: 1 });
      assert.equal(seen.small.scrolls, false);
    });

    it('sends a diagram and a formula as pictures, and a CSV block as a table', T, async () => {
      const [first] = JSON.parse(await send('--json')).facts.tabs;
      const markdown = ['```mermaid', 'flowchart LR', '  A[Draft] --> B[Review]', '```', '', '```latex', 'E = mc^2', '```', '', '```csv', 'Region,Orders', 'North,120', '```'].join('\n');
      await ctx.daemon.command(['artifact', JSON.stringify({ action: 'call', url: `open-artifacts://artifact/${ctx.id}`, name: 'update', args: { call: { ref: { object: 'node', id: first.id }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', source: { markdown } }] } } } })]);
      assert.doesNotMatch(await send('--to', 'official', '--tab', 'all'), /source/);
      const { content } = ctx.wechat.drafts.get(ctx.draft);
      const drawn = pictures(content).filter(({ alt }) => alt === 'Mermaid diagram' || alt === 'E = mc^2');
      assert.equal(drawn.length, 2, content);
      for (const { src } of drawn) assert.equal(ctx.wechat.pictures.get(src).toString('hex', 0, 4), '89504e47');
      assert.match(content, />North<\/td><td[^>]*>120<\/td>/);
      assert.doesNotMatch(content, /flowchart|<svg/);
    });

    it('leaves nothing behind in the doc’s folder and says no secret', T, async () => {
      const left = filesOf(ctx.doc).filter(name => /^exports\/|article|open-artifacts-send/.test(name));
      assert.deepEqual(left, []);
      for (const secret of [ctx.wechat.appSecret, ...ctx.wechat.tokens()]) {
        assert.ok(!ctx.said.join('\n').includes(secret), 'the command said a secret');
        assert.ok(!ctx.daemon.log().includes(secret), 'the daemon’s log has a secret');
      }
    });
  });
}
