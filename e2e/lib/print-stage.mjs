// A page in a frame, with a stand-in for the frame's shell around it: the page runs the built page script and is asked to
// lay itself out for paper as the shell asks it. Used where a test needs a page of its own for each case, and what the
// page answers.
//
// The shell and the page are on two origins of one server (`localhost` and `page.localhost`), as in an open artifact. The
// stand-in makes the frame as wide as paper when the page asks for that, and nothing else.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { repoRoot } from './target.mjs';

const CLIENT = path.join(repoRoot, 'dist', 'daemon', 'frame-host', 'client');
export const isBuilt = () => fs.existsSync(path.join(CLIENT, 'print.js'));

const PAPER = { portrait: 816, landscape: 1056 };

const stage = `<!doctype html><style>body{margin:0}iframe{border:0;display:block}</style><iframe id="frame"></iframe><script>
  const frame = document.getElementById('frame');
  window.heard = [];
  addEventListener('message', ({ data }) => {
    if (!data || data.__frame_print_ready !== true) return;
    heard.push(data);
    if (data.narrow) frame.style.width = (data.landscape ? ${PAPER.landscape} : ${PAPER.portrait}) + 'px';
  });
  window.tell = message => frame.contentWindow.postMessage(message, '*');
</script>`;

/** Serves the pages it is given to `browser`; `close()` stops the server. */
export async function printStage(browser) {
  const pages = [];
  let origin;
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, origin);
    const reply = (type, body) => res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' }).end(body);
    const script = pathname.match(/^\/_runtime\/open-artifacts-(page|print)\.js$/)?.[1];
    if (script) return reply('text/javascript', fs.readFileSync(path.join(CLIENT, `${script}.js`)));
    if (pathname === '/') return reply('text/html', stage);
    const { html, before } = pages[Number(pathname.match(/^\/page\/(\d+)$/)?.[1])] ?? {};
    if (html === undefined) return res.writeHead(404).end();
    const boot = `${before ? `<script>${before}</script>` : ''}<script>window.__OPEN_ARTIFACTS_FRAME=${JSON.stringify({ shellOrigin: origin })}</script><script src="/_runtime/open-artifacts-page.js"></script>`;
    return reply('text/html', html.replace(/<!doctype html>/i, doctype => doctype + boot));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  origin = `http://localhost:${port}`;

  /** Opens `html` in a frame of this size. `before`: run in it ahead of the page script, to stand in for another browser. */
  async function open(html, { width = 1000, height = 700, before } = {}) {
    const tab = await browser.load(`${origin}/`, { settle: 0, ignore: [/favicon/] });
    const at = `http://page.localhost:${port}/page/${pages.push({ html, before }) - 1}`;
    await tab.evaluate(`new Promise(done => { document.head.insertAdjacentHTML('beforeend', '<style>#frame{width:${width}px;height:${height}px}</style>'); frame.onload = () => done(true); frame.src = ${JSON.stringify(at)}; })`);
    /** What `expression` gives in the page. */
    const inPage = async expression => {
      const ask = `location.hostname === 'page.localhost' && parent === top && window !== top ? (async () => { try { return { value: await (${expression}) }; } catch (error) { return { error: String(error) }; } })() : undefined`;
      let answer;
      // The frame's document answers a moment after its load.
      for (let tries = 0; !answer && tries < 50; tries++) {
        if (tries) await new Promise(done => setTimeout(done, 50));
        answer = (await tab.evaluateAll(ask)).find(Boolean);
      }
      if (!answer || answer.error) throw new Error(`${expression.slice(0, 200)}: ${answer?.error ?? 'the page did not answer'}`);
      return answer.value;
    };
    // The frame gets its size later than its document when the browser runs it in a process of its own, and the page hears
    // of it with the next frame it draws.
    await inPage(`(async () => { while (innerWidth !== ${width} || innerHeight !== ${height}) await new Promise(done => setTimeout(done, 10)); await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))); return true; })()`);
    let count = 0;
    return {
      tab,
      inPage,
      /**
       * Has the page laid out for paper, and answers what it said: the height of the print (`h`) and of a sheet (`page`),
       * `bleed`, and, for the shell's own print (`plain`), the paper it asked for first (`paper`).
       */
      async layOut({ plain = false, within = 20000 } = {}) {
        const request = `print-${++count}`;
        await tab.evaluate(`(tell(${JSON.stringify({ __frame_chrome_cmd: true, cmd: 'export', format: 'print', request, ...(plain ? { plain: true } : {}) })}), true)`);
        const answers = `heard.filter(m => m.request === ${JSON.stringify(request)})`;
        if (!(await tab.waitFor(`${answers}.some(m => !m.narrow)`, within))) throw new Error(`the page did not answer within ${within} ms: ${await tab.evaluate(`JSON.stringify(${answers})`)}`);
        const said = await tab.evaluate(answers);
        const { __frame_print_ready: _, request: __, ...size } = said.at(-1);
        const wish = said.find(m => m.narrow);
        return { ...size, ...(wish ? { paper: wish.landscape ? 'landscape' : 'portrait' } : {}) };
      },
      /** The print is over: the page goes back to the screen, and the frame to its width. */
      async putBack({ printed = true } = {}) {
        await tab.evaluate(`(tell({ __frame_print_done: true, printed: ${printed} }), frame.style.width = '', true)`);
        await inPage('new Promise(done => setTimeout(() => done(true), 100))');
      },
      close: () => tab.close(),
    };
  }
  return { open, close: () => new Promise(resolve => server.close(resolve)) };
}
