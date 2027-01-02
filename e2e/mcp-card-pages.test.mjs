// End-to-end test of what the preview card (`ArtifactPreview`, packages/daemon/src/mcp-preview.ts) turns through for each
// type, over real MCP: a real daemon (in this process, from source, in a temporary home) with a copy of a test artifact
// per type, its type server's pictures taken by headless Chrome, and the card itself in a chat app's page that passes its
// tool calls on to the daemon.
//
// A design goes from its whole canvas to each artboard, a whiteboard through its pages, a spreadsheet through its tabs, a
// film through its scenes, and a doc, a design system and a page by the screen. A check of a picture whose artifact has
// not changed costs none; taking a picture is no change. The card remembers its page for a host that keeps view state,
// tells the model what is on screen, and sends the comments, when there are any. Its Open in browser works in the ChatGPT
// app too, which drops this computer's addresses. The pictures hold the artifact and not the editor's bars, and a doc's
// chart is drawn in them.
//
// Claude Code in the Claude desktop app gets this card too, through its plugin's own bridge (`open-artifacts mcp`): the
// app keeps this computer's pages out of the conversation. Its card gets a tool's `content` alone here, as it does from
// Claude Code when the person has a PostToolUse hook.
//
// Skipped (with the reason) with E2E_BROWSER=0, without Chrome, or before `npm run build`. OA_E2E_SHOTS=<folder> keeps pictures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots, useBrowserPool } from './lib/browser.mjs';
useBrowserPool();
import { freePort } from './lib/cloudflare.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const IN_CARD = "location.pathname.endsWith('/card.html')";
const inScript = value => JSON.stringify(value).replace(/</g, '\\u003c');

/** Per type: the test artifact, how many pages it has, and the title and place of its first two. */
const PAGES = {
  design: { sample: 'design/sections', count: 4, first: [undefined, undefined], second: ['Cedar Ridge', '#artboard-Main.dc.html'] },
  whiteboard: { sample: 'whiteboard/pages', count: 8, first: ['Overview', '#page-p1'], second: ['Details', '#page-p2'] },
  sheets: { sample: 'sheets/sales', count: 2 },
  motion: { sample: 'motion/captions', count: 3, first: ['Talk', '#t2'], second: ['Talk, part 2', '#t6'] },
  docs: { sample: 'docs/review', count: 3, first: [undefined, undefined], second: [undefined, undefined] },
  'design-system': { sample: 'design-system/tidepool', count: null, first: [undefined, undefined], second: [undefined, undefined] },
  page: { sample: null, count: 2, first: [undefined, undefined], second: [undefined, undefined] },
};

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
}

/** Where an editor's bars stand on its page and page one has nothing of its own, `[x, y, width, height]`: all is even there. */
const BARS = {
  design: [[12, 12, 34, 36], [867, 12, 221, 36], [341, 628, 418, 40]],
  whiteboard: [[12, 12, 160, 376], [925, 12, 163, 36], [284, 624, 532, 44]],
  docs: [[900, 6, 190, 36], [14, 50, 34, 30], [1020, 50, 70, 30]],
  sheets: [[307, 597, 534, 34], [1060, 4, 36, 20]],
};

/**
 * A chat app's page: frames the card and answers it, passing its tool calls on to the daemon. It takes every link the card
 * asks it to open and opens none, which is what the ChatGPT app does with this computer's addresses.
 */
function chatPage(result, viewState, hostInfo) {
  return `<!doctype html><meta charset="utf-8"><title>Chat</title><style>body{margin:0}iframe{display:block;border:0;width:760px;height:640px}</style>
<iframe id="card" sandbox="allow-scripts allow-same-origin" src="card.html"></iframe>
<script>
window.asked = [];
const card = document.getElementById('card');
addEventListener('message', async (e) => {
  const m = e.data;
  if (e.source !== card.contentWindow || m?.jsonrpc !== '2.0' || m.method === undefined) return;
  const post = (message) => card.contentWindow.postMessage({ jsonrpc: '2.0', ...message }, '*');
  if (m.id !== undefined) window.asked.push({ method: m.method, params: m.params });
  if (m.method === 'ui/initialize') post({ id: m.id, result: { protocolVersion: m.params.protocolVersion, hostInfo: ${inScript(hostInfo)},
    hostCapabilities: { serverTools: {}, openLinks: {}, message: {}, updateModelContext: { text: {} }, viewState: { maxBytes: 65536 } },
    hostContext: { theme: 'light', locale: 'en-US', ...(${inScript(viewState)} ? { viewState: ${inScript(viewState)} } : {}) } } });
  else if (m.method === 'ui/notifications/initialized') post({ method: 'ui/notifications/tool-result', params: ${inScript(result)} });
  else if (m.method === 'tools/call') post({ id: m.id, result: await (await fetch('tool', { method: 'POST', body: JSON.stringify(m.params) })).json() });
  else if (m.id !== undefined) post({ id: m.id, result: {} });
});
</script>`;
}

/**
 * The plugin's bridge as Claude Code starts and greets it: first the probe for revision 2026-07-28, then `initialize`
 * with `capabilities`. In the desktop app those name MCP Apps; in a terminal they do not.
 */
async function claudeCode(capabilities) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/SESSION|_THREAD_ID$|CONVERSATION_ID$|^CLAUDE/.test(key)));
  const child = spawn(process.execPath, [path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts'), 'mcp', '--harness', 'claude-code'], { cwd: path.dirname(process.env.OPEN_ARTIFACTS_HOME), env, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  let last = 0;
  child.once('exit', code => { for (const { reject } of waiting.values()) reject(new Error(`the bridge ended (${code})`)); });
  readline.createInterface({ input: child.stdout }).on('line', line => {
    const reply = JSON.parse(line);
    waiting.get(reply.id)?.resolve(reply);
    waiting.delete(reply.id);
  });
  const send = message => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const ask = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++last, { resolve, reject });
    send({ id: last, method, params });
  });
  const clientInfo = { name: 'claude-code', title: 'Claude Code', version: '2.1.355' };
  const modern = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': clientInfo, 'io.modelcontextprotocol/clientCapabilities': capabilities };
  assert.equal((await ask('server/discover', { _meta: modern })).error?.code, -32601);
  await ask('initialize', { protocolVersion: '2025-11-25', capabilities, clientInfo });
  send({ method: 'notifications/initialized' });
  return {
    rpc: async (method, params) => {
      const { result, error } = await ask(method, params);
      assert.equal(error, undefined, `${method}: ${error?.message}`);
      return result;
    },
    close: () => { child.removeAllListeners('exit'); child.kill(); },
  };
}

describe('the preview card turns through every type', { skip: skip() }, () => {
  const ctx = { urls: {}, roots: {}, viewState: null };
  const shots = screenshots();
  const picture = (type, page, since) => ctx.rpc('tools/call', { name: 'ArtifactPreview', arguments: { url: ctx.urls[type], page, ...(since ? { since } : {}) } });

  before(async () => {
    const tmp = tmpDir('mcp-card-pages');
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_RELEASE_NOTES: 'off',
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: url => ctx.browse?.(url) ?? false });
    for (const [type, { sample }] of Object.entries(PAGES)) {
      const root = path.join(tmp, type);
      if (sample) fs.cpSync(path.join(repoRoot, 'test-artifacts', sample), root, { recursive: true });
      else {
        fs.mkdirSync(root);
        const bands = ['#c62828', '#2e7d32', '#1565c0', '#6a1b9a'].map(color => `<section style="height:300px;background:${color}"></section>`);
        fs.writeFileSync(path.join(root, 'index.html'), `<!doctype html><meta charset="utf-8"><title>Bands</title><style>body{margin:0}</style>${bands.join('')}`);
      }
      ctx.roots[type] = root;
      ctx.urls[type] = `open-artifacts://artifact/${ctx.daemon.store.create({ root, type, title: `Pages of ${type}` }).id}`;
    }
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${ctx.daemon.token}`, 'X-Open-Artifacts-UI': '1', 'X-Open-Artifacts-Harness': 'codex', 'X-Open-Artifacts-Preview': '1' };
    ctx.rpc = async (method, params) => {
      const body = await (await fetch(`${ctx.daemon.origin}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
      assert.equal(body.error, undefined, `${method}: ${body.error?.message}`);
      return body.result;
    };
    ctx.card = (await ctx.rpc('resources/read', { uri: 'ui://open-artifacts/preview.html' })).contents[0];
    ctx.shown = await ctx.rpc('tools/call', { name: 'ShowArtifact', arguments: { url: ctx.urls.whiteboard } });
    ctx.server = http.createServer(async (req, res) => {
      // A conversation of Claude Code's, whose card and tool calls go through its bridge.
      const claude = req.url.startsWith('/claude/') ? ctx.claude : null;
      if (claude) req.url = req.url.slice('/claude'.length);
      const { rpc, card, shown } = claude ?? { rpc: ctx.rpc, card: ctx.card, shown: ctx.shown };
      if (req.url === '/tool') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const result = await rpc('tools/call', JSON.parse(body));
        // Claude Code hands a card this much of a result once a PostToolUse hook has seen it (any hook, whatever it says).
        if (claude) { delete result.structuredContent; delete result._meta; }
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
      }
      if (req.url === '/card.html') {
        return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:" }).end(card.text);
      }
      if (req.url === '/blank') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Blank</title>');
      if (req.url === '/chat') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(chatPage(shown, claude ? null : ctx.viewState, { name: 'chat', version: '1' }));
      if (req.url === '/chatgpt') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(chatPage(ctx.shown, null, { name: 'chatgpt', client_type: 'codex_desktop' }));
      res.writeHead(404).end();
    });
    await new Promise((resolve, reject) => { ctx.server.once('error', reject); ctx.server.listen(0, '127.0.0.1', resolve); });
    ctx.chat = `http://127.0.0.1:${ctx.server.address().port}/chat`;
  });

  after(async () => {
    await ctx.browser?.close();
    ctx.server?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  for (const [type, expected] of Object.entries(PAGES)) {
    it(`${type}: each page has its own picture, and past the last there is none`, T, async () => {
      const taken = [];
      for (const page of [1, 2]) {
        const result = await picture(type, page);
        assert.equal(result.isError, false, result.content[0]?.text);
        const shown = result.structuredContent;
        assert.ok(shown.image.startsWith('data:image/jpeg;base64,/9j/'), type);
        if (process.env.OA_E2E_SHOTS) fs.writeFileSync(path.join(process.env.OA_E2E_SHOTS, `card-${type}-${page}.jpg`), Buffer.from(shown.image.split(',')[1], 'base64'));
        taken.push(shown);
      }
      const [first, second] = taken;
      assert.notEqual(first.image, second.image);
      assert.deepEqual([first.page, second.page], [1, 2]);
      assert.equal(first.count, second.count);
      if (expected.count) assert.equal(first.count, expected.count); else assert.ok(first.count > 2);
      if (expected.first) assert.deepEqual([[first.title, first.place], [second.title, second.place]], [expected.first, expected.second]);
      // Taking pictures changed nothing, so a check of the first costs none.
      assert.equal(second.stamp, first.stamp);
      assert.deepEqual((await picture(type, 1, first.stamp)).structuredContent, { unchanged: true, stamp: first.stamp });
      const past = await picture(type, 99);
      assert.equal(past.isError, true);
      assert.match(past.content[0].text, /no_page/);
    });
  }

  /** Runs `code` (`px(x, y)`: the pixel's red, green and blue) on a picture, in the browser's canvas. */
  const looksAt = async (image, code) => {
    ctx.browser ??= await launch({ width: 900, height: 720 });
    const page = await ctx.browser.load(`${ctx.chat.replace(/chat$/, 'blank')}`, { ready: 'true', ignore: [/favicon\.ico/] });
    try {
      return await page.evaluate(`(async () => {
        const img = new Image(); img.src = ${JSON.stringify(image)}; await img.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height });
        const drawing = canvas.getContext('2d'); drawing.drawImage(img, 0, 0);
        const data = drawing.getImageData(0, 0, img.width, img.height).data;
        const px = (x, y) => data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 3);
        ${code}
      })()`);
    } finally {
      await page.close();
    }
  };

  for (const [type, boxes] of Object.entries(BARS)) {
    it(`${type}: the picture leaves the editor's bars out`, T, async () => {
      const { image } = (await picture(type, 1)).structuredContent;
      const uneven = await looksAt(image, `return ${JSON.stringify(boxes)}.map(([left, top, width, height]) => {
        const levels = [];
        for (let y = top; y < top + height; y++) for (let x = left; x < left + width; x++) { const [r, g, b] = px(x, y); levels.push((r + g + b) / 3); }
        const middle = [...levels].sort((a, b) => a - b)[levels.length >> 1];
        return levels.filter(level => Math.abs(level - middle) > 40).length / levels.length;
      });`);
      assert.ok(uneven.every(share => share < 0.02), `something is drawn where the bars were: ${uneven}`);
    });
  }

  it('a doc\'s chart is in its picture', T, async () => {
    const { image } = (await picture('docs', 1)).structuredContent;
    const blue = await looksAt(image, 'let n = 0; for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) { const [r, g, b] = px(x, y); if (b > 150 && b - r > 100) n++; } return n / (img.width * img.height);');
    assert.ok(blue > 0.03, `its bars cover ${blue} of the picture`);
  });

  it('counts the comments a card would ask the agent to read, and changes nothing by asking', T, async () => {
    const count = async () => (await ctx.rpc('tools/call', { name: 'ArtifactPreview', arguments: { url: ctx.urls.whiteboard, comments: true } })).structuredContent;
    assert.deepEqual(await count(), { comments: 0 });
    ctx.browser ??= await launch({ width: 900, height: 720 });
    const id = ctx.urls.whiteboard.split('/').at(-1);
    const board = "/^\\/whiteboard\\/[^/]+\\/$/.test(location.pathname)";
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: `${board} && document.readyState === 'complete'`, ignore: [/favicon\.ico/] });
    try {
      const made = (await page.evaluateAll(`${board} ? fetch('_api/comments/create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: { anchor: '{"point":[40,40]}', label: 'Board', text: 'Which station?' } }) }).then(r => r.status) : undefined`)).find(v => v !== undefined);
      assert.equal(made, 200);
    } finally {
      await page.close();
    }
    const { stamp } = (await picture('whiteboard', 1)).structuredContent;
    assert.deepEqual(await count(), { comments: 1 });
    assert.equal((await picture('whiteboard', 1, stamp)).structuredContent.unchanged, true);
  });

  it('a change on disk makes the next check take a new picture', T, async () => {
    const before = (await picture('page', 1)).structuredContent;
    fs.writeFileSync(path.join(ctx.roots.page, 'index.html'), '<!doctype html><meta charset="utf-8"><title>Bands</title><body style="background:#ffb300">');
    const after = (await picture('page', 1, before.stamp)).structuredContent;
    assert.ok(after.image && after.image !== before.image);
    assert.notEqual(after.stamp, before.stamp);
    assert.equal(after.count, undefined, 'one screen has no pager');
  });

  it('the card turns a whiteboard\'s pages, tells the model, sends comments, and comes back at its page', T, async () => {
    ctx.browser ??= await launch({ width: 900, height: 720 });
    const at = (position, title) => `${IN_CARD} && document.getElementById('position').textContent.trim() === '${position}' && document.getElementById('caption').textContent.includes('${title}') && document.getElementById('image').naturalWidth > 0 && !document.getElementById('refresh').disabled`;
    const asked = async (page, method) => (await page.evaluate('window.asked')).filter(m => m.method === method).map(m => m.params);
    const click = async (page, id) => {
      const point = (await page.evaluateAll(`${IN_CARD} ? (() => { const r = document.getElementById('${id}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })() : undefined`)).find(v => v !== undefined);
      await page.click(...point);
    };
    const open = () => ctx.browser.load(ctx.chat, { ready: `${IN_CARD} && document.getElementById('image').naturalWidth > 0`, ignore: [/favicon\.ico/], settle: 200 });
    let page = await open();
    try {
      assert.ok(await page.waitFor(at('1 / 8', 'Overview'), 5000));
      await click(page, 'next');
      assert.ok(await page.waitFor(at('2 / 8', 'Details'), 20000), 'the next page did not come');
      await shots(page, 'card-whiteboard-second.png');
      // What the person looks at, for the model's next turn; and where the card is, for the host to keep.
      assert.ok(await until(async () => (await asked(page, 'ui/update-model-context')).some(p => /Details/.test(p.content[0].text)), 5000), 'the model is not told the page');
      assert.ok(await until(async () => (await asked(page, 'ui/set-view-state')).at(-1)?.state?.page === 2, 5000), 'the page is not kept');
      ctx.viewState = (await asked(page, 'ui/set-view-state')).at(-1).state;
      await click(page, 'open');
      assert.ok(await until(async () => (await asked(page, 'ui/open-link')).length > 0, 5000));
      assert.match((await asked(page, 'ui/open-link'))[0].url, /#page-p2$/);
      await click(page, 'send');
      assert.ok(await page.waitFor(`${IN_CARD} && document.getElementById('send').textContent === 'Sent'`, 5000));
      assert.ok((await asked(page, 'tools/call')).some(call => call.arguments.comments === true), 'it did not ask whether there are comments');
      assert.match((await asked(page, 'ui/message'))[0].content[0].text, new RegExp(ctx.urls.whiteboard));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
    // The conversation is opened again: the host hands the card what it kept.
    page = await open();
    try {
      assert.ok(await page.waitFor(at('2 / 8', 'Details'), 20000), 'the card did not come back at its page');
      assert.deepEqual((await asked(page, 'tools/call')).map(call => call.arguments.page), [2], 'it asked for another page first');
    } finally {
      await page.close();
    }
  });

  it('Claude Code in the Claude desktop app gets this card, with a doc\'s pages in it, and none in a terminal', T, async () => {
    ctx.browser ??= await launch({ width: 900, height: 720 });
    const bridges = [];
    const bridge = async capabilities => { bridges.push(await claudeCode(capabilities)); return bridges.at(-1).rpc; };
    const cardTools = ({ tools }) => tools.filter(tool => ['ShowArtifact', 'ArtifactPreview'].includes(tool.name));
    try {
      const rpc = await bridge({ roots: { listChanged: true }, extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } });
      const uri = cardTools(await rpc('tools/list')).find(tool => tool.name === 'ShowArtifact')?._meta?.ui?.resourceUri;
      const card = (await rpc('resources/read', { uri })).contents[0];
      // The app refuses this computer's address, so a card that asked to frame it would stay empty.
      assert.deepEqual(card._meta.ui.csp.frameDomains, []);
      ctx.claude = { rpc, card, shown: await rpc('tools/call', { name: 'ShowArtifact', arguments: { url: ctx.urls.docs } }) };
      const page = await ctx.browser.load(ctx.chat.replace(/chat$/, 'claude/chat'), { ready: `${IN_CARD} && document.getElementById('image')?.naturalWidth > 0`, ignore: [/favicon\.ico/], settle: 200 });
      const at = position => `${IN_CARD} && document.getElementById('position').textContent.trim() === '${position}' && document.getElementById('image').getClientRects().length > 0 && !document.getElementById('refresh').disabled`;
      try {
        assert.ok(await page.waitFor(at('1 / 3'), 5000), 'the doc does not show');
        const called = async () => (await page.evaluate('window.asked')).filter(m => m.method === 'tools/call').map(m => m.params.arguments.page);
        // Claude Code may take many seconds to allow a call, so the first picture came with the result.
        assert.deepEqual(await called(), []);
        const point = (await page.evaluateAll(`${IN_CARD} ? (() => { const r = document.getElementById('next').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })() : undefined`)).find(v => v !== undefined);
        await page.click(...point);
        assert.ok(await page.waitFor(at('2 / 3'), 20000), 'the next page did not come');
        await shots(page, 'card-claude-code-doc.png');
        // Claude Code checks each call as the agent's own: the card makes none that the person did not ask for.
        const send = (await page.evaluateAll(`${IN_CARD} ? (() => { const r = document.getElementById('send').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })() : undefined`)).find(v => v !== undefined);
        await page.click(...send);
        assert.ok(await page.waitFor(`${IN_CARD} && document.getElementById('send').textContent === 'Sent'`, 5000));
        assert.deepEqual(await called(), [2]);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
      assert.deepEqual(cardTools(await (await bridge({ roots: { listChanged: true } }))('tools/list')), []);
    } finally {
      ctx.claude = null;
      for (const { close } of bridges) close();
    }
  });

  it('Open in browser works in the ChatGPT app, which says it opened this computer\'s address and does not', T, async () => {
    ctx.browser ??= await launch({ width: 900, height: 720 });
    const address = `${ctx.daemon.origin}/a/${ctx.urls.whiteboard.split('/').at(-1)}#page-p1`;
    const ready = `${IN_CARD} && document.getElementById('image').naturalWidth > 0 && !document.getElementById('refresh').disabled`;
    const offered = `${IN_CARD} && document.getElementById('address').getClientRects().length > 0`;
    const page = await ctx.browser.load(ctx.chat.replace(/chat$/, 'chatgpt'), { ready, ignore: [/favicon\.ico/], settle: 200 });
    const open = async () => {
      const point = (await page.evaluateAll(`${IN_CARD} ? (() => { const r = document.getElementById('open').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })() : undefined`)).find(v => v !== undefined);
      await page.click(...point);
    };
    const opened = [];
    try {
      // The daemon on this computer opens the page, at the place the card shows.
      ctx.browse = url => { opened.push(url); return true; };
      await open();
      assert.ok(await until(async () => opened.length > 0, 5000), 'nothing opened the page');
      assert.deepEqual(opened, [address]);
      assert.equal(await page.waitFor(offered, 500), false, 'it offers the address although the page opened');
      assert.deepEqual((await page.evaluate('window.asked')).filter(m => m.method === 'ui/open-link'), []);
      // No browser to open it in: the address is there to copy.
      ctx.browse = null;
      await open();
      assert.ok(await page.waitFor(`${offered} && document.getElementById('address').value === ${inScript(address)}`, 5000), 'the address is not offered');
      assert.deepEqual(page.problems, []);
    } finally {
      ctx.browse = null;
      await page.close();
    }
  });
});
