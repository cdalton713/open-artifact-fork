// A doc whose page loses its server, in Chrome: what is typed is kept in the browser and joined with what others wrote
// once it is back, a place both changed offers the two versions, a comment waits and is posted, and words typed in a tab
// someone deleted meanwhile get a tab of their own.
//
// First on a doc served on this computer, with the page's requests failing (the DevTools protocol takes its network
// away; for a server on this computer that is a server that doesn't answer) and the other side writing through the
// command line, as an agent does. Then on a doc of a site at a name of a local network (`oa.lan`, as host-phone.test.mjs
// has it), where the page's words are the ones for no network, and the other side is a guest with an editing link.
// The daemon stopping and starting under an open page is in docs-restart.test.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launch, screenshots } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { freePort, startNode } from './lib/docs-rig.mjs';
import { buttonNamed, chromeSkip, focusTaken, startWait } from './lib/editor.mjs';
import { clickOn } from './lib/host-page.mjs';
import { until } from './lib/http.mjs';
import { install, removeTmp, repoRoot, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 90000 };
const shots = screenshots();
const built = fs.existsSync(path.join(typePath('docs'), 'scripts/editors/docs/index.html'));
/** Requests that fail while the page has no network. */
const IGNORE = [/\/favicon\.ico$/, /Failed to fetch|net::ERR_|ERR_INTERNET_DISCONNECTED|Failed to load resource/];

const PILL = `document.querySelector('[data-testid="offline-pill"]')`;
const face = `${PILL}?.dataset.face ?? null`;
const button = (words, scope = 'document') => `[...${scope}.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(words)} && b.getClientRects().length)`;
/** The selection toolbar's Comment. */
const COMMENT = `[...document.querySelectorAll('[role="toolbar"] button')].find(b => (b.getAttribute('aria-label') ?? b.textContent).trim().startsWith('Comment') && b.getClientRects().length)`;
const lineWith = words => `[...document.querySelectorAll('.doc-text p, .doc-text li, .doc-text h1')].find(p => p.textContent.includes(${JSON.stringify(words)}))`;

/** What `fn` answered once it was truthy; the last answer when it never was. */
async function answer(fn, ms = 10000) {
  let last;
  await until(async () => (last = await fn()), ms);
  return last;
}

/** What a case does in a tab with a doc: `run` evaluates in the frame that holds the doc. */
function hands(page) {
  const run = async expression => (await page.evaluateAll(`document.querySelector('.doc-text') ? (${expression}) : undefined`)).find(value => value !== undefined && value !== null) ?? null;
  const shows = async (expression, what, ms = 15000) => {
    const last = await answer(() => run(expression), ms);
    assert.ok(last, `${what}: ${JSON.stringify(last)}; the page: ${await run('document.body.innerText.slice(0, 1500)')}`);
    return last;
  };
  const place = element => run(`(() => { const e = ${element}; if (!e) return null; const r = e.getBoundingClientRect(); return r.width ? [r.x + r.width / 2, r.y + r.height / 2] : null; })()`);
  return {
    page,
    run,
    shows,
    /** Clicks an element once it is there and holds still. */
    async click(element, press = (x, y) => page.click(x, y)) {
      let was;
      const at = await answer(async () => {
        const now = await place(element);
        const still = now && was && now.join() === was.join() ? now : null;
        was = now;
        return still;
      });
      assert.ok(at, `nothing to click: ${element}`);
      const frame = await page.evaluate(`(() => { const r = document.querySelector('iframe')?.getBoundingClientRect(); return r ? [r.x, r.y] : [0, 0]; })()`);
      await press(frame[0] + at[0], frame[1] + at[1]);
      await focusTaken(page);
    },
    /** Puts the mouse over an element, to read its tip. */
    hover(element) {
      return this.click(element, (x, y) => page.hover(x, y));
    },
    /** Puts the caret right after `words`, with the mouse, or selects them. */
    async point(words, select = false) {
      await shows(`!!(${lineWith(words)})`, `a line with ${words}`);
      await run(`(() => {
        const line = ${lineWith(words)};
        line.closest('.doc-text').focus();
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        let text = '', from = -1;
        const start = line.textContent.indexOf(${JSON.stringify(words)}), end = start + ${words.length};
        for (let at = 0; walker.nextNode(); at += walker.currentNode.data.length) {
          const here = walker.currentNode;
          if (start >= at && start < at + here.data.length) range.setStart(here, start - at);
          if (end > at && end <= at + here.data.length) range.setEnd(here, end - at);
        }
        if (!${select}) range.collapse(false);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      })()`);
      await focusTaken(page);
    },
    /** Changes words in the doc by typing. */
    async retype(words, others) {
      await this.point(words, true);
      await page.type(others);
      await shows(`!!(${lineWith(others)})`, `typed ${others}`);
    },
    /** Selects words, and sends a comment about them. */
    async comment(words, text) {
      await this.point(words, true);
      await this.click(COMMENT);
      await shows(`document.activeElement?.matches('textarea, [contenteditable="true"]') && !document.activeElement.classList.contains('doc-text')`, 'the comment box');
      await page.type(text);
      await page.press('Enter');
    },
    network: offline => page.cdpFrames('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }),
    text: words => shows(`!!(${lineWith(words)})`, `the page shows ${words}`),
  };
}

/** The problems of a page besides asking for a tab that is deleted. */
const asking = problems => problems.filter(problem => !/HTTP 404: .*\/doc\/read$/.test(problem));

const skip = chromeSkip() || (!built && 'docs is not built (npm run build)');

describe('docs in Chrome: the page loses its server', { skip }, () => {
  let docs, browser;

  before(async () => {
    const { dir } = install(typePath('docs'), 'docs');
    docs = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-offline-state'), 'state'), HOME: tmpDir('docs-offline-home'), OPEN_ARTIFACTS_USER: 'E2E' });
    browser = await launch({ width: 1200, height: 800 });
  });

  after(async () => {
    await browser?.close();
    await docs?.run(['stop']).catch(() => {});
    removeTmp();
  });

  /** A doc of `markdown`, open, with what a case asks of it; the agent writes through the command line. */
  async function open(name, markdown) {
    const root = path.join(tmpDir(`docs-offline-${name}`), 'doc');
    const source = path.join(tmpDir(`docs-offline-${name}-src`), 'doc.md');
    fs.writeFileSync(source, markdown);
    const tab = (await docs.json(['create', root, '--markdown', source, '--name', 'Plan'])).lids.f;
    const { url } = await docs.json(['open', root, '--json']);
    const page = await browser.load(url, { ready: `document.querySelector('.doc-text')`, ignore: IGNORE });
    const read = async (id = tab) => (await docs.run(['read', root, id, '--markdown'])).stdout.replace(/^\{.*\n/, '').trim();
    const agent = ops => docs.json(['update', root, JSON.stringify({ tab, ops })]);
    return {
      ...hands(page),
      root,
      url,
      tab,
      read,
      agent,
      replaced: (text, by) => agent([{ op: 'replace', target: { kind: 'find', text }, source: { text: by } }]),
      saved: async (expected, id) => assert.ok(await until(async () => expected.test(await read(id)), 15000), `saved: ${await read(id)}`),
      batch: batch => docs.json(['batch', root, JSON.stringify({ batch })]),
    };
  }

  it('what is typed meanwhile is kept, then joined with what the agent wrote, which the page lists and washes', T, async () => {
    const doc = await open('typing', '# Plan\n\nThe launch is on Monday.\n\nBring the red folder.\n\n- [ ] Book the room\n\nThe end.');
    await doc.network(true);
    await doc.point('The end.');
    await doc.page.type(' Typed meanwhile.');
    await doc.shows(`(${face}) === 'kept'`, 'the pill');
    assert.equal(await doc.run(`!!document.querySelector('[data-testid="save-banner"]')`), false, 'the pill says it: no banner too');
    await shots(doc.page, 'local-kept.png');
    await doc.replaced('Monday', 'Friday');
    await doc.agent([{ op: 'insert', target: { kind: 'find', text: 'Bring the red folder.' }, side: 'after', source: { markdown: ' And a pen.' } }]);
    assert.doesNotMatch(await doc.read(), /Typed meanwhile/);
    await doc.network(false);
    await doc.saved(/The end\. Typed meanwhile\./);
    await doc.text('The launch is on Friday.');
    await doc.shows(`${PILL}?.textContent.includes('Changes from Agent')`, 'whose changes');
    await doc.shows(`!!document.querySelector('.doc-others-words')`, 'the new words are washed');
    // The agent's caret may stand within a stretch, which draws it in two.
    assert.equal(await doc.run(`[...document.querySelectorAll('.doc-others-words')].map(e => e.textContent).join('')`), 'FridayAnd a pen.');
    await shots(doc.page, 'local-changes.png');
    await doc.click(PILL);
    await doc.shows(`document.querySelector('[data-testid="offline-changes"]')?.innerText.includes('Changed: “Monday” to “Friday”')`, 'the list');
    const list = await doc.run(`document.querySelector('[data-testid="offline-changes"]').innerText`);
    assert.match(list, /Added: “And a pen\.”/);
    assert.match(list, /Highlights last a few minutes\./);
    assert.doesNotMatch(list, /Typed meanwhile/);
    await shots(doc.page, 'local-changes-open.png');
    await doc.click(`[...document.querySelectorAll('[data-testid="offline-changes"] button')].find(b => b.textContent.includes('Friday'))`);
    await doc.shows(`getSelection().anchorNode?.parentElement?.closest('p')?.textContent.includes('Friday')`, 'the caret at the change');
    await doc.shows(`!document.querySelector('[data-testid="offline-changes"]')`, 'the list closes');
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('a place both changed keeps the doc’s version and offers the person’s: Keep theirs, Keep yours, and undo', T, async () => {
    const doc = await open('clash', 'The fee is 100 dollars.\n\nIt starts in June.');
    await doc.network(true);
    await doc.retype('100', '130');
    await doc.retype('June', 'July');
    await doc.shows(`(${face}) === 'kept'`, 'the pill');
    await doc.replaced('100', '120');
    await doc.replaced('June', 'May');
    await doc.network(false);
    await doc.shows(`document.querySelectorAll('[data-testid="clash-version"]').length >= 2`, 'the two versions');
    const said = await doc.run(`[...document.querySelectorAll('[data-testid="clash-version"]')].map(e => e.innerText.replace(/\\s+/g, ' ').trim())`);
    assert.match(said.join('\n'), /You wrote offline.*130/);
    assert.match(said.join('\n'), /(In the doc now|Agent wrote).*120/);
    await shots(doc.page, 'local-clash.png');
    const NOTE = `[...document.querySelectorAll('[data-toast]')].some(e => /edited the same text/.test(e.textContent))`;
    await doc.shows(`!!document.querySelector('[data-testid="clash-accept"]') && document.querySelector('[data-testid="clash-accept"]').textContent === 'Keep yours' && document.querySelector('[data-testid="clash-leave"]').textContent === 'Keep the other'`, 'the buttons');
    const card = words => `[...document.querySelectorAll('[data-testid="clash-version"]')].find(e => e.textContent.includes(${JSON.stringify(words)})).closest('[data-suggest-card]')`;
    await doc.click(`(${card('130')}).querySelector('[data-testid="clash-accept"]')`);
    await doc.saved(/The fee is 130 dollars\./);
    await shots(doc.page, 'local-clash-kept.png');
    await doc.click(button('Undo'));
    await doc.saved(/The fee is 120 dollars\./);
    await doc.shows(`!!(${card('130')})`, 'the card is back');
    await doc.click(`(${card('July')}).querySelector('[data-testid="clash-leave"]')`);
    await doc.shows(`!(${lineWith('July')})`, 'theirs is kept');
    await doc.saved(/It starts in May\./);
    assert.equal(await doc.run(NOTE), false, 'the cards were in sight: no note besides');
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  /** Two lines of a long doc written over on both sides, the second one `y` down the window once the page is back online. */
  async function twoClashes(name, y) {
    const lines = Array.from({ length: 60 }, (_, index) => `Line ${index + 1} of the plan.`);
    lines[24] = 'The fee is 100 dollars.';
    lines[31] = 'It starts in June.';
    const doc = await open(name, lines.join('\n\n'));
    await doc.network(true);
    await doc.retype('100', '130');
    await doc.retype('June', 'July');
    await doc.shows(`(${face}) === 'kept'`, 'the pill');
    await doc.replaced('100', '120');
    await doc.replaced('June', 'May');
    const line = words => `(${lineWith(words)}).getBoundingClientRect()`;
    const scrollTo = y => doc.run(`document.querySelector('[data-doc-scroll]').scrollBy(0, ${line('It starts in')}.top - ${y})`);
    await scrollTo(y);
    await doc.network(false);
    const card = words => `[...document.querySelectorAll('[data-testid="clash-version"]')].find(e => e.textContent.includes(${JSON.stringify(words)}))?.closest('[data-suggest-card]')`;
    await doc.shows(`!!(${card('130')}) && !!(${card('July')})`, 'both cards');
    const accept = words => `(${card(words)}).querySelector('[data-testid="clash-accept"]').getBoundingClientRect()`;
    return { doc, line, scrollTo, card, accept };
  }

  it('the cards of the places met on reconnecting come up until the last one shows its buttons', T, async () => {
    const { doc, line, scrollTo, card, accept } = await twoClashes('clash-first', 600);
    const box = words => `(${card(words)}).getBoundingClientRect()`;
    await doc.shows(`${accept('July')}.bottom <= innerHeight - 39 && ${accept('July')}.bottom > innerHeight - 160`, 'the last one’s buttons are in the window');
    await doc.shows(`Math.abs(${box('July')}.top - ${box('130')}.bottom - 8) < 2 && ${box('July')}.top < ${line('It starts in')}.top`, 'the first one ends over it');
    await shots(doc.page, 'local-clash-first.png');
    await scrollTo(-200);
    await doc.run(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))`);
    await scrollTo(600);
    await doc.shows(`Math.abs(${box('130')}.top - ${line('The fee is')}.top) < 12 && ${accept('July')}.top > innerHeight`, 'back by their words');
    await shots(doc.page, 'local-clash-first-back.png');
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('with one place decided, the next that would end below the window comes up to the pointer', T, async () => {
    // Out of the window when the page reconnects, so the cards stay by their words.
    const { doc, line, scrollTo, card, accept } = await twoClashes('clash-next', -200);
    await scrollTo(600);
    await doc.shows(`${accept('July')}.top > innerHeight`, 'the second one’s buttons are below the window');
    await shots(doc.page, 'local-clash-next-before.png');
    const pressed = await doc.run(`${accept('130')}.top`);
    await doc.click(`(${card('130')}).querySelector('[data-testid="clash-accept"]')`);
    await doc.shows(`!(${card('130')}) && Math.abs((${card('July')}).getBoundingClientRect().bottom - ${pressed - 8}) < 2`, 'the next card ends just over the button');
    await shots(doc.page, 'local-clash-next.png');
    // It is back by its words once they have been out of the window.
    await scrollTo(1000);
    await doc.run(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))`);
    await scrollTo(300);
    await doc.shows(`Math.abs((${card('July')}).getBoundingClientRect().top - ${line('It starts in')}.top) < 12`, 'back by its words');
    await doc.click(`(${card('July')}).querySelector('[data-testid="clash-accept"]')`);
    await doc.saved(/It starts in July\./);
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('words typed in a line someone deleted are offered back', T, async () => {
    const doc = await open('putback', 'First line.\n\nThe second line stands here.\n\nLast line.');
    await doc.network(true);
    await doc.point('stands here');
    await doc.page.type(' and waits');
    await doc.shows(`(${face}) === 'kept'`, 'the pill');
    const { id } = await doc.run(`({ id: (${lineWith('stands here')}).dataset.bid ?? (${lineWith('stands here')}).id })`);
    await doc.agent([{ op: 'delete', target: { kind: 'blocks', ids: [id] }, force: true }]);
    await doc.network(false);
    await doc.shows(`!!(${button('Put it back')})`, 'Put it back');
    assert.ok(await doc.run(`!!(${button('Leave it out')})`));
    await shots(doc.page, 'local-put-back.png');
    await doc.click(button('Put it back'));
    await doc.saved(/The second line stands here and waits\./);
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('a place out of sight is told in a note, which F6 reaches, and Show goes there', T, async () => {
    const doc = await open('note', ['The fee is 100 dollars.', ...Array.from({ length: 60 }, (_, index) => `Line ${index + 1} of the plan.`), 'The end.'].join('\n\n'));
    await doc.network(true);
    await doc.retype('100', '130');
    await doc.point('The end.');
    await doc.run(`(${lineWith('The end.')}).scrollIntoView({ block: 'center' })`);
    await doc.page.type(' Typed last.');
    await doc.shows(`(${face}) === 'kept'`, 'the pill');
    await doc.replaced('100', '120');
    await doc.network(false);
    const NOTE = `[...document.querySelectorAll('[data-toast]')].find(e => e.textContent.includes('You and Agent edited the same text.'))`;
    await doc.shows(`!!(${NOTE})`, 'the note');
    await shots(doc.page, 'local-note.png');
    await doc.page.press('F6');
    await doc.shows(`!!document.activeElement?.closest('[data-toast-viewport]')`, 'F6 goes to the note');
    for (let presses = 0; presses < 4 && (await doc.run(`document.activeElement?.textContent.trim() !== 'Show'`)); presses++) await doc.page.press('Tab');
    assert.equal(await doc.run(`document.activeElement.textContent.trim()`), 'Show');
    await doc.page.press('Enter');
    await doc.shows(`(() => { const r = document.querySelector('[data-testid="clash-version"]')?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= innerHeight; })()`, 'the two versions are on the screen');
    await doc.shows(`!(${NOTE})`, 'the note is gone');
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('a comment and a reply written meanwhile wait on the page and are posted once', T, async () => {
    const doc = await open('comment', 'The fee is 100 dollars.\n\nThe end.');
    const threads = async () => (await (await fetch(new URL('_api/comments', doc.url))).json()).threads;
    await doc.network(true);
    await doc.comment('100', 'Is this right?');
    await doc.shows(`!!document.querySelector('[data-kept-comment]')`, 'the comment waits');
    await doc.shows(`document.querySelector('[data-testid="will-post"]')?.textContent.includes('Will post when this doc reconnects.')`, 'it says so');
    await shots(doc.page, 'local-comment-waits.png');
    await doc.replaced('100', '120');
    await doc.network(false);
    assert.ok(await until(async () => (await threads()).length === 1, 15000), 'not posted');
    const [thread] = await threads();
    assert.match(thread.messages[0].text, /^> Written about an earlier version of this text\n\nIs this right\?$/);
    await doc.shows(`!document.querySelector('[data-kept-comment]')`, 'it no longer waits');
    assert.equal((await threads()).length, 1, 'posted once');
    await doc.network(true);
    const REPLY = `document.querySelector('[data-comment-card="${thread.id}"] [data-reply-box] textarea, [data-comment-card="${thread.id}"] [data-reply-box] [contenteditable="true"]')`;
    if (!(await doc.run(`!!(${REPLY})`))) await doc.click(`document.querySelector('[data-comment-card="${thread.id}"]')`);
    await doc.click(REPLY);
    await doc.page.type('And with tax?');
    await doc.page.press('Enter');
    await doc.shows(`!!document.querySelector('[data-testid="will-post"]')`, 'the reply waits');
    await shots(doc.page, 'local-reply-waits.png');
    assert.equal((await threads())[0].messages.length, 1);
    await doc.network(false);
    assert.ok(await until(async () => (await threads())[0].messages.length === 2, 15000), 'the reply is not posted');
    assert.equal((await threads())[0].messages[1].text, 'And with tax?');
    await doc.shows(`!document.querySelector('[data-testid="will-post"]')`, 'the reply no longer waits');
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  /** The page's comment requests go wrong as `window.__break` says of their address: 'lost' is done, but not answered; 'held' is answered on `window.__let()`; 'cut' never leaves; 'closed' leaves the thread resolved, as a host may. */
  const breakable = page => page.evaluateAll(`(() => {
    const send = window.fetch;
    window.__tries = [];
    window.fetch = async function (input, init) {
      const where = String(input?.url ?? input).replace(/.*_api\\/comments\\//, '');
      const how = init?.method === 'POST' && window.__break?.[where];
      if (init?.method === 'POST') window.__tries.push(where);
      if (how === 'cut') throw new TypeError('Failed to fetch');
      const answer = await send.call(this, input, init);
      if (how === 'closed') return send.call(this, String(input?.url ?? input).replace(/reply$/, 'resolve'), { ...init, body: JSON.stringify({ threadId: JSON.parse(init.body).threadId, resolved: true }) });
      if (how === 'held') await new Promise(next => (window.__let = next));
      if (how === 'lost') throw new TypeError('Failed to fetch');
      return answer;
    };
  })()`);
  const breaks = (page, how) => page.evaluateAll(`window.__break = ${JSON.stringify(how)}`);
  /** How often the page sent requests to an address. */
  const tries = async (page, where) => (await page.evaluateAll('window.__tries')).flat().filter(each => each === where).length;
  const threadsOf = async doc => (await (await fetch(new URL('_api/comments', doc.url))).json()).threads;
  /** What the agent's last wait was handed of a doc's comments, by the message it is about. */
  const handed = doc => {
    const dir = path.join(doc.root, '_agent/taken');
    return (fs.existsSync(dir) ? fs.readdirSync(dir) : []).map(file => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).context?.comment?.messages.at(-1)?.text);
  };
  const REPLY_IN = id => `document.querySelector('[data-comment-card="${id}"] [data-reply-box] textarea')`;

  it('a comment that is saved while its answer is lost is there once, and so is the agent’s word of it', T, async () => {
    const doc = await open('answer-lost', 'The fee is 100 dollars.\n\nThe end.');
    let wait = await startWait({ cli: docs }, doc.root, 60);
    try {
      await breakable(doc.page);
      await breaks(doc.page, { create: 'lost' });
      await doc.point('100', true);
      await doc.click(COMMENT);
      await doc.page.type('@Agent Is this right?');
      await doc.shows(`!!document.querySelector('[data-send-to-agent] input:checked')`, 'the comment goes to the agent');
      await doc.page.press('Enter');
      await doc.shows(`!!document.querySelector('[data-kept-comment]')`, 'the comment waits');
      assert.equal((await threadsOf(doc)).length, 1, 'it is on the server');
      await breaks(doc.page, {});
      await doc.shows(`!document.querySelector('[data-kept-comment]')`, 'it no longer waits');
      assert.equal((await wait.done).code, 0);
      assert.deepEqual(handed(doc), ['@Agent Is this right?']);
      const [thread] = await threadsOf(doc);
      assert.equal((await threadsOf(doc)).length, 1);
      assert.equal(await doc.run(`document.querySelectorAll('[data-comment-card]').length`), 1);

      wait = await startWait({ cli: docs }, doc.root, 60);
      await breaks(doc.page, { reply: 'lost' });
      if (!(await doc.run(`!!(${REPLY_IN(thread.id)})`))) await doc.click(`document.querySelector('[data-comment-card="${thread.id}"]')`);
      await doc.click(REPLY_IN(thread.id));
      await doc.page.type('@Agent And with tax?');
      await doc.shows(`!!document.querySelector('[data-send-to-agent] input:checked')`, 'the reply goes to the agent');
      await doc.page.press('Enter');
      await doc.shows(`!!document.querySelector('[data-kept-comment]')`, 'the reply waits');
      await breaks(doc.page, {});
      await doc.shows(`!document.querySelector('[data-kept-comment]')`, 'the reply no longer waits');
      assert.equal((await wait.done).code, 0);
      assert.deepEqual((await threadsOf(doc)).map(each => each.messages.map(message => message.text)), [['@Agent Is this right?', '@Agent And with tax?']]);
      assert.deepEqual(handed(doc), ['@Agent And with tax?']);
      wait = await startWait({ cli: docs }, doc.root, 3);
      assert.equal((await wait.done).code, 2, 'the agent is told once more');
      assert.deepEqual(doc.page.problems, []);
    } finally {
      wait.child.kill();
      await wait.exited;
      await doc.page.close();
    }
  });

  it('a reply to a resolved comment is there once when opening the comment again fails', T, async () => {
    const doc = await open('reopen', 'The fee is 100 dollars.\n\nThe end.');
    await doc.comment('100', 'Is this right?');
    assert.ok(await until(async () => (await threadsOf(doc)).length === 1, 10000), 'not posted');
    const [{ id }] = await threadsOf(doc);
    await doc.click(`document.querySelector('[data-comment-card="${id}"] [aria-label="Resolve"]')`);
    assert.ok(await until(async () => (await threadsOf(doc))[0].status === 'resolved', 10000), 'not resolved');
    await doc.page.close();
    // A link to the comment opens it, resolved or not.
    const link = new URL(doc.url);
    link.searchParams.set('comment', id);
    const again = hands(await browser.load(link.href, { ready: `document.querySelector('.doc-text')`, ignore: IGNORE }));
    await breakable(again.page);
    await breaks(again.page, { reply: 'closed', resolve: 'cut' });
    await again.click(REPLY_IN(id));
    await again.page.type('It is not.');
    await again.page.press('Enter');
    assert.ok(await until(async () => (await tries(again.page, 'resolve')) >= 2, 20000), 'opening it is not tried again');
    assert.equal(await tries(again.page, 'reply'), 1, 'the reply went out again');
    assert.equal((await threadsOf(doc))[0].status, 'resolved');
    await breaks(again.page, {});
    assert.ok(await until(async () => (await threadsOf(doc))[0].status === 'open', 40000), 'it is not opened');
    assert.deepEqual((await threadsOf(doc))[0].messages.map(message => message.text), ['Is this right?', 'It is not.']);
    assert.deepEqual(again.page.problems, []);
    await again.page.close();
  });

  it('Discard on a comment that is on its way deletes it once it lands', T, async () => {
    const doc = await open('discard', 'The fee is 100 dollars.\n\nThe end.');
    await breakable(doc.page);
    await breaks(doc.page, { create: 'cut' });
    await doc.comment('100', 'Never mind this');
    await doc.shows(`!!document.querySelector('[data-kept-comment]')`, 'the comment waits');
    await breaks(doc.page, { create: 'held' });
    assert.ok(await until(async () => (await threadsOf(doc)).length === 1, 40000), 'it is not on its way');
    await doc.click(`document.querySelector('[data-kept-comment] button[aria-label="Discard"]')`);
    await doc.shows(`!document.querySelector('[data-kept-comment]')`, 'it is gone from the page');
    await doc.page.evaluateAll('window.__let?.()');
    assert.ok(await until(async () => (await threadsOf(doc)).length === 0, 15000), 'it stays on the server');
    await doc.shows(`!document.querySelector('[data-comment-card]')`, 'and from the threads');
    await shots(doc.page, 'local-comment-discarded.png');
    assert.equal(await tries(doc.page, 'create'), 2);
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('a reply being written on a suggestion says how it ended, not how a decision that was taken back would have ended it', T, async () => {
    const doc = await open('taken-back', 'We meet on Monday.\n\nThe end.');
    const { suggestId: day } = await docs.json(['update', doc.root, JSON.stringify({ tab: doc.tab, suggest: true, ops: [{ op: 'replace', target: { kind: 'find', text: 'Monday' }, source: { text: 'Tuesday' } }] })]);
    const card = `document.querySelector('[data-suggest-card="${day}"]')`;
    const box = `document.querySelector('[data-comment-card="new"] textarea')`;
    const blocked = `document.querySelector('[data-comment-blocked]')?.textContent.trim()`;
    await doc.click(`${card}?.querySelector('p, div')`);
    await doc.click(`[...${card}.querySelectorAll('button')].find(b => b.textContent.trim() === 'Reply')`);
    await doc.click(box);
    await doc.page.type('Tuesday is a holiday.');
    await doc.network(true);
    await doc.run(`(${card}.querySelector('button[aria-label^="Accept suggestion:"]').click(), true)`);
    await doc.shows(`${blocked} === 'This suggestion was accepted; a reply can no longer be sent from here.'`, 'the box says it was accepted');
    await doc.shows(`(${face}) === 'kept'`, 'the pill');
    await doc.click(button('Undo'));
    await doc.shows(`!!${card} && !document.querySelector('[data-comment-blocked]')`, 'the suggestion is back');
    await doc.network(false);
    await doc.shows(`(${face}) !== 'kept'`, 'connected again');
    const other = hands(await browser.load(doc.url, { ready: `document.querySelector('.doc-text')`, ignore: IGNORE }));
    await other.shows(`!!${card}`, 'the card in the other window');
    await other.run(`(${card}.querySelector('button[aria-label^="Reject suggestion:"]').click(), true)`);
    await doc.shows(`${blocked}`, 'it says nothing of the suggestion that is gone');
    assert.equal(await doc.run(blocked), 'A reply can no longer be sent from here.');
    assert.equal(await doc.run(`${box}.value`), 'Tuesday is a holiday.');
    assert.deepEqual([...doc.page.problems, ...other.page.problems], []);
    await other.page.close();
    await doc.page.close();
  });

  it('a tab deleted meanwhile: what was typed in it is in a tab of its own, and Restore tab brings both back', T, async () => {
    const doc = await open('tab', 'The first tab.');
    const made = await doc.batch([{ $lid: 'n', verb: 'create', object: 'file', payload: { name: 'Notes' } }, { verb: 'create', object: 'node', payload: { parent: { object: 'file', id: '$lid:n' }, markdown: 'Notes so far.' } }]);
    const notes = made.lids.n;
    await until(async () => (await doc.run(`(location.hash = '', location.hash = ${JSON.stringify(notes)}, document.body.innerText.includes('Notes so far.'))`)), 10000);
    await doc.text('Notes so far.');
    await doc.network(true);
    await doc.point('Notes so far.');
    await doc.page.type(' Mine, written offline.');
    await doc.shows(`(${face}) === 'kept'`, 'the pill');
    await docs.json(['delete', doc.root, JSON.stringify({ ref: { object: 'file', id: notes } })]);
    await doc.network(false);
    await doc.shows(`!!(${button('Restore tab')})`, 'the note');
    await doc.text('Mine, written offline.');
    await shots(doc.page, 'local-tab.png');
    await doc.click(button('Restore tab'));
    await doc.saved(/Notes so far\. Mine, written offline\./, notes);
    assert.deepEqual(doc.page.problems.filter(problem => !/HTTP 404: .*\/doc\/read$/.test(problem)), [], 'a problem besides asking for the deleted tab');
    await doc.page.close();
  });

  const TABLE = 'Above.\n\n| Item | Owner | Cost |\n| --- | --- | --- |\n| Pens | Ada | 4 |\n| Ink | Ben | 9 |\n\nBelow.';
  const NOTES = `[...document.querySelectorAll('[data-toast]')].map(e => e.textContent).join('\\n')`;

  it('what was typed in a table column the agent deleted meanwhile is a paragraph after the table, and a note says so', T, async () => {
    const doc = await open('column-gone', TABLE);
    await doc.network(true);
    await doc.point('Ada');
    await doc.page.type(' and her sister Grace');
    await doc.shows(`(${face}) === 'kept'`, 'the pill');
    const cells = [...(await docs.run(['read', doc.root, doc.tab, '--view'])).stdout.matchAll(/<cell id='([^']+)'/g)].map(match => match[1]);
    await doc.agent([{ op: 'delete', target: { kind: 'blocks', ids: [cells[1], cells[4], cells[7]] }, force: true }]);
    await doc.network(false);
    await doc.saved(/^Above\.\s+\| Item \| Cost \|\n\| --- \| --- \|\n\| Pens \| 4 \|\n\| Ink \| 9 \|\s+and her sister Grace\s+Below\.$/);
    await doc.shows(`${NOTES}.includes('What you typed offline was kept in its own paragraph. Agent replaced or deleted the text around it.')`, 'the note');
    await shots(doc.page, 'local-column-gone.png');
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('a table column deleted offline is back where it stood when the agent wrote in it meanwhile, and a note says so', T, async () => {
    const doc = await open('column-back', TABLE);
    await doc.network(true);
    await doc.point('Ada');
    await doc.hover(lineWith('Ada'));
    await doc.click(`document.querySelector('[data-table-grip][data-kind=col]')`);
    await doc.click(`[...document.querySelectorAll('[role^="menuitem"]')].find(e => e.textContent.trim() === 'Delete column')`);
    await doc.shows(`!(${lineWith('Owner')})`, 'the column is gone from the page');
    await doc.shows(`(${face}) === 'kept'`, 'the pill');
    await doc.replaced('Ada', 'Ada Lovelace');
    await doc.network(false);
    await doc.text('Ada Lovelace');
    await doc.saved(/\| Item \| Owner \| Cost \|\n\| --- \| --- \| --- \|\n\| Pens \| Ada Lovelace \| 4 \|\n\| Ink \| Ben \| 9 \|/);
    assert.deepEqual(await doc.run(`[...document.querySelectorAll('.doc-text tr')].map(row => [...row.children].map(cell => cell.textContent).join(' | '))`), ['Item | Owner | Cost', 'Pens | Ada Lovelace | 4', 'Ink | Ben | 9']);
    await doc.shows(`/Agent edited “[^”]*Ada Lovelace[^”]*”, so it wasn’t deleted\\./.test(${NOTES})`, 'the note');
    await shots(doc.page, 'local-column-back.png');
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  /** The doc's other tabs, each with a line. */
  async function moreTabs(doc, ...names) {
    const made = await doc.batch(names.flatMap(name => [{ $lid: name, verb: 'create', object: 'file', payload: { name } }, { verb: 'create', object: 'node', payload: { parent: { object: 'file', id: `$lid:${name}` }, markdown: `${name} so far.` } }]));
    return names.map(name => made.lids[name]);
  }
  const tabsOf = async doc => (await docs.json(['read', doc.root])).files;

  it('two tabs deleted at once are kept in a tab each, in a browser that keeps nothing', T, async () => {
    const doc = await open('two-tabs', 'The first tab.');
    const ids = await moreTabs(doc, 'North', 'South');
    await doc.run(`(Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true }), true)`);
    for (const name of ['North', 'South']) {
      await until(async () => doc.run(`(location.hash = '', location.hash = ${JSON.stringify(ids[name === 'North' ? 0 : 1])}, document.body.innerText.includes('${name} so far.'))`), 10000);
      await doc.text(`${name} so far.`);
    }
    await doc.network(true);
    await doc.point('South so far.');
    await doc.page.type(' Mine in the south.');
    await doc.run(`(location.hash = ${JSON.stringify(ids[0])}, true)`);
    await doc.point('North so far.');
    await doc.page.type(' Mine in the north.');
    await doc.text('Mine in the north.');
    await docs.json(['batch', doc.root, JSON.stringify({ batch: ids.map(id => ({ verb: 'delete', ref: { object: 'file', id } })) })]);
    await doc.network(false);
    const madeOf = async () => (await tabsOf(doc)).filter(({ name }) => /^From a deleted tab/.test(name));
    const kept = async () => Promise.all((await madeOf()).map(({ id }) => doc.read(id)));
    assert.ok(await until(async () => (await kept()).length >= 2, 15000), JSON.stringify(await tabsOf(doc)));
    assert.deepEqual((await kept()).sort(), ['North so far. Mine in the north.', 'South so far. Mine in the south.']);
    // A tab asked for again, after no answer, is known by its name.
    assert.equal(new Set((await madeOf()).map(({ name }) => name)).size, 2);
    assert.deepEqual(asking(doc.page.problems), []);
    await doc.page.close();
  });

  it('a page closed just after it made that tab leaves the next page no second one to make', T, async () => {
    const doc = await open('one-tab', 'The first tab.');
    const [notes] = await moreTabs(doc, 'Notes');
    await until(async () => doc.run(`(location.hash = '', location.hash = ${JSON.stringify(notes)}, document.body.innerText.includes('Notes so far.'))`), 10000);
    await doc.text('Notes so far.');
    // As if it was closed before the browser had it that the edits are in a tab of their own.
    await doc.run(`(IDBObjectStore.prototype.put = (put => function (entry) { return entry.aside ? this.count() : put.call(this, entry); })(IDBObjectStore.prototype.put), true)`);
    await doc.network(true);
    await doc.point('Notes so far.');
    await doc.page.type(' Mine, written offline.');
    await doc.shows(`(${face}) === 'kept'`, 'the pill');
    await docs.json(['delete', doc.root, JSON.stringify({ ref: { object: 'file', id: notes } })]);
    await doc.network(false);
    await doc.shows(`!!(${button('Restore tab')})`, 'the note');
    await doc.page.close();
    const again = hands(await browser.load(doc.url, { ready: `document.querySelector('.doc-text')`, ignore: IGNORE }));
    await again.shows(`!!(${button('Restore tab')})`, 'the next page has the note');
    assert.deepEqual((await tabsOf(doc)).filter(({ name }) => /^From a deleted tab/.test(name)).length, 1);
    await again.click(button('Restore tab'));
    await doc.saved(/Notes so far\. Mine, written offline\./, notes);
    assert.deepEqual(asking(again.page.problems), []);
    await again.page.close();
  });

  it('what a closed page left for one tab is saved by a page that shows another', T, async () => {
    const doc = await open('stray', 'The first line.');
    const made = await doc.batch([{ $lid: 'n', verb: 'create', object: 'file', payload: { name: 'Other' } }, { verb: 'create', object: 'node', payload: { parent: { object: 'file', id: '$lid:n' }, markdown: 'Another tab.' } }]);
    const other = made.lids.n;
    await doc.network(true);
    await doc.point('The first line.');
    await doc.page.type(' Left behind.');
    await doc.shows(`(${face}) === 'kept'`, 'the pill');
    await doc.page.close();
    assert.doesNotMatch(await doc.read(), /Left behind/);
    const again = hands(await browser.load(`${doc.url}#${other}`, { ready: `document.querySelector('.doc-text')?.textContent.includes('Another tab.')`, ignore: IGNORE }));
    await doc.saved(/The first line\. Left behind\./);
    assert.equal(await again.run(`!!(${lineWith('Another tab.')})`), true, 'the page still shows the other tab');
    assert.deepEqual(again.page.problems, []);
    await again.page.close();
  });

  it('a second window says what the first one keeps, and saves it once the first is closed', T, async () => {
    const doc = await open('windows', 'The first line.\n\nThe second line.');
    const second = hands(await browser.load(doc.url, { ready: `document.querySelector('.doc-text')`, ignore: IGNORE }));
    await doc.network(true);
    await second.network(true);
    await doc.point('The first line.');
    await doc.page.type(' From the first window.');
    await second.point('The second line.');
    await second.page.type(' From the second.');
    const NOTE = `[...document.querySelectorAll('[data-toast]')].some(e => e.textContent.includes('Edits you made in another browser tab or window are saved on this device.'))`;
    await second.shows(NOTE, 'the note');
    await shots(second.page, 'local-windows.png');
    await doc.page.close();
    await second.shows(`!(${NOTE})`, 'nothing waits in another window');
    assert.doesNotMatch(await doc.read(), /From the first window/);
    await second.network(false);
    await doc.saved(/The first line\. From the first window\.\s+The second line\. From the second\./);
    await second.text('The first line. From the first window.');
    assert.deepEqual(second.page.problems, []);
    await second.page.close();
  });

  it('edits kept longer than a week in a closed page are let go, and the page says from when they were', T, async () => {
    const doc = await open('old', 'The first line.');
    await doc.network(true);
    await doc.point('The first line.');
    await doc.page.type(' Too old.');
    await doc.shows(`(${face}) === 'kept'`, 'the pill');
    const aged = await doc.run(`new Promise((done, failed) => {
      const opening = indexedDB.open('oa-docs.op-wal');
      opening.onerror = failed;
      opening.onsuccess = () => {
        const store = opening.result.transaction('ops', 'readwrite').objectStore('ops');
        store.getAll().onsuccess = ({ target }) => {
          for (const entry of target.result) store.put({ ...entry, at: entry.at - 8 * 24 * 60 * 60 * 1000 });
          store.transaction.oncomplete = () => done(target.result.length);
        };
      };
    })`);
    assert.ok(aged > 0, 'an edit in the log');
    await doc.page.close();
    const again = await browser.load(doc.url, { ready: `document.querySelector('.doc-text')`, ignore: IGNORE });
    await hands(again).shows(`/Your offline edits from .+ were lost\\./.test(document.body.innerText)`, 'the note');
    await shots(again, 'local-lost.png');
    assert.doesNotMatch(await doc.read(), /Too old/);
    await again.close();
  });

  it('a change that had not arrived when the person restored an earlier version is told as lost to that', T, async () => {
    const doc = await open('restored', '# Plan\n\nThe first line.');
    await doc.point('The first line.');
    await doc.page.press('Enter');
    await doc.page.type('A later line.');
    await doc.saved(/A later line\./);
    const other = hands(await browser.load(doc.url, { ready: `!!(${lineWith('A later line.')})`, ignore: IGNORE }));
    // This page's writes wait, as on a slow connection, while its person restores the doc in another window.
    await doc.page.evaluateAll(`(() => {
      const waits = new Promise(resolve => (window.__let = resolve)), real = window.fetch.bind(window);
      window.fetch = async (url, init) => (String(url).includes('_api/doc/call') && (await waits), real(url, init));
    })()`);
    await doc.page.cdp('Page.bringToFront');
    await doc.point('A later line.');
    await doc.page.type(' With more words.');
    await other.page.cdp('Page.bringToFront');
    await clickOn(other.page, buttonNamed('Version history'));
    await other.click(`[...document.querySelectorAll('[data-testid="history-version"] button[aria-pressed]')].at(-1)`);
    await other.click(`document.querySelector('[data-testid="version-restore"]:not(:disabled, [aria-disabled="true"])')`);
    await other.click(button('Restore', `document.querySelector('[role="alertdialog"], [role="dialog"]')`));
    await doc.saved(/The first line\.$/);
    await doc.page.evaluateAll('window.__let?.()');
    const NOTE = 'Some words weren’t savedA change you made before you restored an earlier version was not applied. It’s kept at the top of the page.';
    await doc.shows(`[...document.querySelectorAll('[data-toast]')].some(e => e.textContent.includes(${JSON.stringify(NOTE)}))`, 'the note');
    assert.equal(await doc.run(`document.querySelectorAll('[data-toast]').length`), 1);
    assert.equal(await doc.run(`document.querySelector('[data-testid="kept-words"] [data-kept-text]')?.textContent`), 'With more words.');
    await other.page.close();
    await doc.page.close();
  });

  it('what needs the server is dimmed and says why, and works again after', T, async () => {
    const doc = await open('held', '# Plan\n\nThe first line.');
    const off = ':disabled, [aria-disabled="true"], [data-disabled]';
    const MEDIA = `document.querySelector('[data-testid="doc-foot-media"]')`;
    const ASK = `document.querySelector('[data-testid="doc-foot-ask"]')`;
    const WHY = `[...document.querySelectorAll('[role="tooltip"], [data-side]')].some(e => e.textContent.includes('This needs a connection.'))`;
    const waiting = await startWait({ cli: docs }, doc.root, 60);
    await doc.shows(`${ASK}?.matches(':not(${off})')`, 'an agent can be asked');
    await doc.replaced('first', 'second');
    await doc.text('The second line.');
    await doc.network(true);
    await doc.point('The second line.');
    await doc.page.type(' More.');
    await doc.run(`${ASK}.focus()`);
    await doc.shows(`(${face}) === 'kept'`, 'the pill');
    await doc.shows(`${MEDIA}?.matches('${off}')`, 'Media is dimmed');
    await doc.hover(MEDIA);
    await doc.shows(WHY, 'why');
    await shots(doc.page, 'local-held.png');
    await doc.hover(`document.querySelector('.doc-text')`);
    await doc.shows(`!(${WHY})`, 'the reason is gone');
    assert.equal(await doc.run(`${ASK}?.matches('${off}')`), true, 'Ask Agent is dimmed');
    await doc.hover(ASK);
    await doc.shows(WHY, 'why the agent can’t be asked');
    await doc.network(false);
    await doc.shows(`${MEDIA}?.matches(':not(${off})') && ${ASK}?.matches(':not(${off})')`, 'they work again');
    assert.equal(await doc.run(`document.activeElement === ${ASK}`), true, 'the button that went off under the keyboard has its focus back');
    await doc.saved(/More\./);
    await doc.page.close();
    waiting.child.kill();
    await waiting.exited;
  });

  it('on a phone the mark floats at the top right, over nothing', T, async () => {
    const doc = await open('phone', '# Plan\n\nThe first line.\n\nThe end.');
    await doc.page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await doc.page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await doc.shows(`matchMedia('(pointer: coarse)').matches && innerWidth <= 390`, 'a phone');
    await doc.network(true);
    await doc.point('The end.');
    await doc.page.type(' On the go.');
    await doc.shows(`(${face}) === 'kept'`, 'the pill');
    await shots(doc.page, 'local-phone.png');
    const { box, under } = await doc.run(`(() => {
      const pill = ${PILL}, box = pill.getBoundingClientRect();
      const over = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const place = e => { const range = document.createRange(); range.selectNodeContents(e); return (e.matches('h1') ? range : e).getBoundingClientRect(); };
      const others = [...document.querySelectorAll('button, [role="button"], .doc-text h1')].filter(e => e !== pill && !pill.contains(e) && e.getClientRects().length && over(box, place(e)));
      return { box: { left: box.left, right: innerWidth - box.right, top: box.top }, under: others.map(e => e.getAttribute('aria-label') ?? e.textContent) };
    })()`);
    assert.ok(box.right >= 0 && box.right <= 16 && box.top <= 16 && box.left > 100, JSON.stringify(box));
    assert.deepEqual(under, []);
    await doc.network(false);
    await doc.saved(/The end\. On the go\./);
    await doc.page.close();
  });
});

const hostPages = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/server/editors/docs/index.html', 'dist/server/support.js'];
const unbuilt = hostPages.filter(file => !fs.existsSync(path.join(repoRoot, file)));

describe('docs in Chrome: a doc of a site, without a network', { skip: chromeSkip() || (unbuilt.length ? `the host's pages are not built (npm run build): no ${unbuilt.join(', ')}` : false) }, () => {
  const ctx = {};

  before(async () => {
    const tmp = tmpDir('docs-offline-site');
    const { dir } = install(typePath('docs'), 'docs');
    ctx.docs = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'state'), HOME: path.join(tmp, 'home'), OPEN_ARTIFACTS_USER: 'E2E' });
    const root = path.join(tmp, 'doc');
    const source = path.join(tmp, 'doc.md');
    fs.writeFileSync(source, '# Trip\n\nThe fee is 100 dollars.\n\nBring the red folder.\n\nThe end.');
    await ctx.docs.json(['create', root, '--markdown', source, '--name', 'Trip']);
    const port = await freePort();
    ctx.app = `http://oa.lan:${port}`;
    const env = { ...process.env, OA_DATA_DIR: path.join(tmp, 'data'), OA_PORT: String(port), OA_BIND: '127.0.0.1', OA_APP_ORIGIN: ctx.app, OA_CONTENT_ORIGIN: `http://{id}.oa-content.lan:${port}` };
    for (const name of ['OA_OWNER_KEY', 'OA_SIGNING_KEYS', 'OA_CONTENT_SAME_SITE', 'OA_GUESTS', 'OA_PUBLIC_ACCESS']) delete env[name];
    const main = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
    const imported = spawnSync(process.execPath, [main, 'import', root], { env, encoding: 'utf8', timeout: 60000 });
    const id = /as (art_[0-9a-z]+)/.exec(imported.stdout)?.[1];
    assert.ok(id, `import failed: ${imported.stdout}\n${imported.stderr}`);
    ctx.host = startNode([main, 'serve'], env);
    const signIn = await answer(() => /(http:\/\/\S+\/auth\/sign-in#key=\S+)/.exec(ctx.host.log)?.[1], 30000);
    assert.ok(signIn, `the host printed no sign-in address:\n${ctx.host.log}`);
    const args = ['--host-resolver-rules=MAP *.lan 127.0.0.1'];
    ctx.browser = await launch({ width: 1200, height: 800, args });
    ctx.guestBrowser = await launch({ width: 1200, height: 800, args });
    const home = await ctx.browser.load(signIn, { ready: `document.getElementById('key')?.value.length > 0`, ignore: IGNORE });
    await clickOn(home, `document.querySelector('form[action="/auth/owner-key"] button[type=submit]')`, 'Sign in');
    assert.ok(await home.waitFor(`location.href === ${JSON.stringify(`${ctx.app}/`)}`, 20000), 'did not land on the home page');
    const shared = await home.evaluate(`fetch('/api/open-artifacts.artifact.share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify({ id, access: 'link', links: { editor: true } }))} }).then(r => r.json())`);
    assert.ok(shared.links?.editor?.url, JSON.stringify(shared));
    await home.close();
    ctx.address = `${ctx.app}/a/${id}`;
    const name = `document.querySelector('input[name=name]')`;
    const guest = await ctx.guestBrowser.load(shared.links.editor.url, { ready: name, ignore: IGNORE });
    await guest.evaluate(`${name}.value = 'Maya'; ${name}.form.requestSubmit()`);
    ctx.maya = hands(guest);
    await ctx.maya.text('The end.');
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.guestBrowser?.close();
    await ctx.host?.end();
    await ctx.docs?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('the page says Offline and keeps the edits; back online a place a guest changed too has both versions under their names', T, async () => {
    const { maya } = ctx;
    const mine = hands(await ctx.browser.load(ctx.address, { ready: `document.querySelector('.doc-text')`, ignore: IGNORE }));
    await mine.text('The fee is 100 dollars.');
    await mine.network(true);
    await mine.retype('100', '130');
    await mine.point('The end.');
    await mine.page.type(' Typed on the train.');
    await mine.shows(`${PILL}?.dataset.face === 'offline' || ${PILL}?.dataset.face === 'kept'`, 'the pill');
    await mine.shows(`${PILL}.textContent.includes('Offline')`, 'its word');
    await shots(mine.page, 'site-offline.png');
    await maya.retype('100', '120');
    await maya.retype('red', 'blue');
    await mine.network(false);
    await maya.text('Typed on the train.');
    await mine.text('Bring the blue folder.');
    await mine.shows(`[...document.querySelectorAll('[data-testid="clash-version"]')].some(e => /Maya wrote/.test(e.textContent) && /120/.test(e.textContent))`, 'Maya’s version');
    await mine.shows(`[...document.querySelectorAll('[data-testid="clash-version"]')].some(e => /You wrote offline/.test(e.textContent) && /130/.test(e.textContent))`, 'mine');
    await mine.shows(`${PILL}?.textContent.includes('Changes from Maya')`, 'whose changes');
    await shots(mine.page, 'site-clash.png');
    await mine.click(`document.querySelector('[data-testid="clash-accept"]')`);
    await maya.text('The fee is 130 dollars.');
    assert.deepEqual(mine.page.problems, []);
    await mine.page.close();
  });

  it('a comment written without a network is posted once it is back', T, async () => {
    const { maya } = ctx;
    const mine = hands(await ctx.browser.load(ctx.address, { ready: `document.querySelector('.doc-text')`, ignore: IGNORE }));
    await mine.text('folder');
    await mine.network(true);
    await mine.comment('folder', 'Which one?');
    await mine.shows(`!!document.querySelector('[data-kept-comment]')`, 'the comment waits');
    assert.equal(await maya.run(`document.body.innerText.includes('Which one?')`), false);
    await mine.network(false);
    await maya.shows(`document.body.innerText.includes('Which one?') || !!document.querySelector('[data-comment-thread], [data-thread-id]')`, 'Maya sees it');
    await mine.shows(`!document.querySelector('[data-kept-comment]')`, 'it no longer waits');
    assert.deepEqual(mine.page.problems, []);
    await mine.page.close();
  });

  it('a guest’s edits made offline two hours ago are told to who wrote since, and Show opens the version they are in', T, async () => {
    const { maya } = ctx;
    const mine = hands(await ctx.browser.load(ctx.address, { ready: `document.querySelector('.doc-text')`, ignore: IGNORE }));
    await maya.network(true);
    await maya.run(`(window.rightNow = Date.now, Date.now = () => window.rightNow() - 2 * 60 * 60 * 1000, true)`);
    await maya.point('The end.');
    await maya.page.type(' From Maya’s train.');
    await maya.text('From Maya’s train.');
    await mine.retype('Trip', 'Journey');
    // Saved is what another page can read: mine says that something is unsaved only after some seconds.
    const third = hands(await ctx.browser.load(ctx.address, { ready: `document.querySelector('.doc-text')`, ignore: IGNORE }));
    await third.text('Journey');
    await third.page.close();
    await maya.run(`(Date.now = window.rightNow, true)`);
    await maya.network(false);
    await mine.text('From Maya’s train.');
    const NOTE = `[...document.querySelectorAll('[data-toast]')].find(e => /^Maya’s offline edits from .+ are now in this doc\\. Some may be older than yours\\./.test(e.textContent))`;
    await mine.shows(`!!${NOTE}`, 'the note');
    await shots(mine.page, 'site-late.png');
    await mine.click(`[...${NOTE}.querySelectorAll('button')].find(b => b.textContent.trim() === 'Show')`);
    const OPEN = `document.querySelector('[data-testid="history-version"]:has(button[aria-pressed="true"])')`;
    assert.match(await mine.shows(`${OPEN}?.textContent`, 'the version'), /Maya.*· Edited offline /);
    await mine.shows(`[...document.querySelectorAll('[data-testid="history-row-note"]')].some(e => /Before offline edits/.test(e.textContent))`, 'the one before');
    await shots(mine.page, 'site-late-version.png');
    assert.deepEqual(mine.page.problems, []);
    await mine.page.close();
  });

  it('a tab its owner deleted while a guest wrote in it offline is back with the guest’s words, and both are told', T, async () => {
    const { maya } = ctx;
    const mine = hands(await ctx.browser.load(ctx.address, { ready: `document.querySelector('.doc-text')`, ignore: IGNORE }));
    const item = words => `[...document.querySelectorAll('[role="menuitem"]')].find(e => e.textContent.trim() === ${JSON.stringify(words)})`;
    const rows = `[...document.querySelectorAll('[data-tabs-list="menu"] [data-tab-row]')]`;
    const picker = `document.querySelector('button[title="Document tabs"]')`;
    const menu = async row => {
      if (!(await mine.run(`${rows}.length`))) await mine.click(picker);
      await mine.hover(`${rows}.at(${row})`);
      await mine.click(`${rows}.at(${row}).closest('[data-tab-line]').querySelector('[data-tab-menu]')`);
    };
    await menu(0);
    await mine.click(item('Duplicate tab'));
    await maya.shows(`!!${picker}`, 'the tabs');
    await maya.click(picker);
    await maya.click(`${rows}.at(-1)`);
    await maya.shows(`!${rows}.length`, 'the list is closed');
    await maya.network(true);
    await maya.point('The end.');
    await maya.page.type(' Written by Maya on the night train home.');
    await maya.text('on the night train home.');
    await menu(-1);
    await mine.click(item('Delete tab'));
    await mine.click(button('Delete'));
    await mine.shows(`!${button('Delete')}`, 'the dialog closes');
    // The server is out of reach once more just as the tab is back: the note waits until the words are in it.
    await maya.page.evaluateAll(`(() => {
      const ask = window.fetch;
      let back = 0;
      window.fetch = (input, init) => {
        const address = String(input?.url ?? input);
        if (/undelete/.test(String(init?.body ?? ''))) return ask(input, init).then(answer => ((back = Date.now()), (window.__outOfReach = 0), answer));
        if (/doc\\/read/.test(address) && Date.now() - back < 4000) return (window.__outOfReach++, Promise.reject(new TypeError('Failed to fetch')));
        return ask(input, init);
      };
    })()`);
    await maya.network(false);
    const note = start => `[...document.querySelectorAll('[data-toast]')].find(e => e.textContent.includes(${JSON.stringify(start)}))`;
    const told = await maya.shows(`${note('Your edits are saved online.')}?.textContent`, 'the note to Maya');
    assert.match(told, /Your edits are saved online\. .+ deleted “.+”, but it was restored to keep them\./);
    assert.ok((await maya.page.evaluateAll('window.__outOfReach ?? 0')).some(count => count > 0), 'the server was in reach all along');
    await shots(maya.page, 'site-tab-back.png');
    await maya.text('Written by Maya on the night train home.');
    const back = `${note('tab you deleted was restored because Maya edited it offline.')}`;
    await mine.shows(`!!${back}`, 'the note to its owner');
    await shots(mine.page, 'site-tab-returned.png');
    await mine.click(`[...${back}.querySelectorAll('button')].find(b => b.textContent.trim() === 'Show')`);
    await mine.text('Written by Maya on the night train home.');
    assert.equal((await mine.run(`document.querySelector('.doc-text').innerText`)).split('on the night train home.').length, 2, 'the words are there once');
    assert.equal(await mine.run(`document.body.innerText.includes('From a deleted tab')`), false);
    // The one who deleted it writes in it again too, and nothing says that a page can't save.
    await mine.point('on the night train home.');
    await mine.page.type(' Read by its owner.');
    await maya.text('on the night train home. Read by its owner.');
    for (const { page } of [mine, maya]) assert.equal(await page.evaluate(`document.body.innerText.includes('Not saved')`), false);
    assert.deepEqual(asking(maya.page.problems), []);
    assert.deepEqual(mine.page.problems, []);
    await mine.page.close();
  });

  it('an earlier version can be restored only with a connection, and says so', T, async () => {
    const off = ':disabled, [aria-disabled="true"], [data-disabled]';
    const RESTORE = `document.querySelector('[data-testid="version-restore"]')`;
    const mine = hands(await ctx.browser.load(ctx.address, { ready: `document.querySelector('.doc-text')`, ignore: IGNORE }));
    await mine.retype('folder', 'bag');
    await ctx.maya.text('bag');
    await clickOn(mine.page, buttonNamed('Version history'));
    await mine.click(`[...document.querySelectorAll('[data-testid="history-version"] button[aria-pressed]')].at(-1)`);
    await mine.shows(`${RESTORE}?.matches(':not(${off})')`, 'Restore this version');
    await mine.network(true);
    await mine.shows(`${RESTORE}?.matches('${off}')`, 'Restore this version is dimmed');
    await mine.hover(RESTORE);
    await mine.shows(`[...document.querySelectorAll('[role="tooltip"], [data-side]')].some(e => e.textContent.includes('This needs a connection.'))`, 'why');
    await shots(mine.page, 'site-held-version.png');
    await mine.network(false);
    await mine.shows(`${RESTORE}?.matches(':not(${off})')`, 'Restore this version works again');
    await mine.page.close();
  });
});
