/**
 * The example blog on a free port, its posts in a temporary folder, driven over HTTP with every request
 * docs/integrating/blog-endpoint.md describes: the token, the configuration, files, a post, its draft, its source,
 * updates, a request sent twice, and what it refuses. The code and the JSON in that guide are tried as well.
 *
 * Run: node --test examples/blog-endpoint/blog-endpoint.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startBlog } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const TOKEN = 'a-token-for-this-test-only';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom\0\0\0\0isommp42'), Buffer.alloc(100, 7)]);

let folder;
let blog;
before(async () => {
  folder = mkdtempSync(join(tmpdir(), 'oa-blog-endpoint-'));
  blog = await startBlog({ token: TOKEN, folder });
});
after(async () => {
  await blog?.close();
  rmSync(folder, { recursive: true, force: true });
});

const ask = (address, { token = TOKEN, headers = {}, ...init } = {}) => fetch(address, { redirect: 'manual', ...init, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
const send = (body, headers = {}) => ask(blog.endpoint, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
const upload = (bytes, name, type) => {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type }), name);
  return ask(`${blog.endpoint}/media`, { method: 'POST', body: form });
};
const rawStatus = (path) => new Promise((done, failed) => get({ host: '127.0.0.1', port: new URL(blog.url).port, path }, (res) => done(res.resume().statusCode)).on('error', failed));
const entry = (properties) => ({ type: ['h-entry'], properties });
const source = async (url) => (await ask(`${blog.endpoint}?q=source&url=${encodeURIComponent(url)}`)).json();
/** The refusal of an answer, in the shape the specification asks for. */
const refusal = async (response, status, error) => {
  assert.equal(response.status, status);
  const body = await response.json();
  assert.equal(body.error, error);
  assert.equal(typeof body.error_description, 'string');
  return body.error_description;
};
const make = async (properties) => {
  const response = await send(entry(properties));
  assert.equal(response.status, 201);
  return { url: response.headers.get('location'), ...(await response.json()) };
};

describe('the token', () => {
  it('is needed to start', () => {
    for (const token of ['', 'short']) {
      const run = spawnSync(process.execPath, [join(here, 'server.mjs'), '--port', '0', '--data', folder], { env: { ...process.env, BLOG_TOKEN: token }, encoding: 'utf8', timeout: 20_000 });
      assert.equal(run.status, 1);
      assert.match(run.stderr, /BLOG_TOKEN/);
    }
  });

  it('is needed for every request, and a wrong one changes nothing', async () => {
    const posts = readdirSync(join(folder, 'posts'));
    for (const [address, init] of [
      [`${blog.endpoint}?q=config`, {}],
      [`${blog.endpoint}?q=source&url=${blog.url}/posts/x`, {}],
      [blog.endpoint, { method: 'POST', body: JSON.stringify(entry({ name: ['No'] })), headers: { 'content-type': 'application/json' } }],
      [`${blog.endpoint}/media`, { method: 'POST', body: Buffer.alloc(3_000_000) }],
    ]) {
      await refusal(await ask(address, { ...init, token: '' }), 401, 'unauthorized');
      await refusal(await ask(address, { ...init, token: `${TOKEN}x` }), 403, 'forbidden');
    }
    assert.deepEqual(readdirSync(join(folder, 'posts')), posts);
  });
});

it('says what it takes', async () => {
  const response = await ask(`${blog.endpoint}?q=config`);
  assert.equal(response.status, 200);
  const config = await response.json();
  assert.equal(config['media-endpoint'], `${blog.endpoint}/media`);
  const own = config['open-artifacts'];
  assert.deepEqual([own.v, own.body, own.update, own.idempotency], [1, 'markdown', 'replace', true]);
  assert.ok(own.properties.includes('post-status'));
  assert.deepEqual(own.fields.map((field) => [field.name, field.type]), [['series', 'choice']]);
  await refusal(await ask(`${blog.endpoint}?q=weather`), 400, 'invalid_request');
  await refusal(await ask(blog.endpoint, { method: 'DELETE' }), 405, 'invalid_request');
});

describe('files', () => {
  it('are told by their content and get a name of the blog’s own', async () => {
    const response = await upload(PNG, '../../posts/evil.html', 'text/html');
    assert.equal(response.status, 201);
    const address = response.headers.get('location');
    assert.match(address, new RegExp(`^${blog.url}/media/[0-9a-f-]{36}\\.png$`));
    const file = await ask(address, { token: '' });
    assert.deepEqual([file.headers.get('content-type'), file.headers.get('x-content-type-options')], ['image/png', 'nosniff']);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), PNG);
  });

  it('may be videos, of which a player can ask a part', async () => {
    const address = (await upload(MP4, 'clip.mp4', 'video/mp4')).headers.get('location');
    assert.match(address, /\.mp4$/);
    const part = await ask(address, { token: '', headers: { range: 'bytes=4-11' } });
    assert.deepEqual([part.status, part.headers.get('content-range'), await part.text()], [206, `bytes 4-11/${MP4.length}`, 'ftypisom']);
    assert.equal((await ask(address, { token: '', headers: { range: 'bytes=9999-' } })).status, 416);
  });

  it('are refused when they are something else, too large, or no form at all', async () => {
    const known = readdirSync(join(folder, 'media'));
    await refusal(await upload('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'a.png', 'image/png'), 400, 'invalid_request');
    await refusal(await upload('<!doctype html><script>alert(1)</script>', 'a.png', 'image/png'), 400, 'invalid_request');
    await refusal(await upload(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(50)]), 'a.mp4', 'video/mp4'), 400, 'invalid_request');
    await refusal(await upload(Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]), 'large.png', 'image/png'), 413, 'invalid_request');
    await refusal(await upload(Buffer.concat([MP4, Buffer.alloc(27 * 1024 * 1024)]), 'large.mp4', 'video/mp4'), 413, 'invalid_request');
    await refusal(await ask(`${blog.endpoint}/media`, { method: 'POST', body: PNG, headers: { 'content-type': 'image/png' } }), 400, 'invalid_request');
    assert.deepEqual(readdirSync(join(folder, 'media')), known);
    for (const path of ['..%2Fposts', '%2e%2e%2fkeys', 'a.png']) assert.equal((await ask(`${blog.url}/media/${path}`, { token: '' })).status, 404);
  });
});

describe('a post', () => {
  it('is kept as Markdown and HTML, and shown', async () => {
    const { url, preview } = await make({
      name: ['One "quoted" title\n---\ndraft: true'],
      summary: ['In short.'],
      content: [{ html: '<p>Some <strong>text</strong></p>', value: 'Some **text**\n' }],
      category: ['notes', 'writing'],
      series: ['guides'],
      'mp-slug': ['first'],
      'post-status': ['published'],
      weather: ['a property nobody here knows'],
    });
    assert.equal(url, `${blog.url}/posts/first`);
    assert.equal(preview, undefined);
    const markdown = readFileSync(join(folder, 'posts', 'first', 'index.md'), 'utf8');
    assert.match(markdown, /^---\ntitle: "One \\"quoted\\" title\\n---\\ndraft: true"\nsummary: "In short\."\ntags: \["notes","writing"\]\nseries: "guides"\ndraft: false\n/);
    assert.ok(markdown.endsWith('\n---\n\nSome **text**\n'));
    assert.equal(readFileSync(join(folder, 'posts', 'first', 'index.html'), 'utf8'), '<p>Some <strong>text</strong></p>');
    const page = await ask(url, { token: '' });
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes('<p>Some <strong>text</strong></p>'));
    const policy = page.headers.get('content-security-policy');
    for (const part of ["default-src 'none'", 'sandbox', "form-action 'none'"]) assert.ok(policy.includes(part), part);
    assert.ok(!/script-src|unsafe|allow-scripts/.test(policy), policy);
    assert.ok((await (await ask(blog.url, { token: '' })).text()).includes(url));
  });

  it('gets an address that is never a path, and never another post’s', async () => {
    const first = await make({ name: ['../../../etc/passwd'], content: ['x'] });
    assert.equal(first.url, `${blog.url}/posts/etc-passwd`);
    assert.equal((await make({ name: ['Same'], 'mp-slug': ['..\\etc//passwd'], content: ['x'] })).url, `${blog.url}/posts/etc-passwd-2`);
    const chinese = await make({ name: ['给博客写一个接口'], content: ['一'] });
    assert.equal(decodeURIComponent(chinese.url), `${blog.url}/posts/给博客写一个接口`);
    assert.equal((await ask(chinese.url, { token: '' })).status, 200);
    assert.match((await make({ name: ['!?'], content: ['x'] })).url, /\/posts\/post-[0-9a-f]{8}$/);
    for (const path of ['..%2F..%2Fkeys', '%', 'a%00b', 'first%2F..%2Ffirst']) assert.equal((await ask(`${blog.url}/posts/${path}`, { token: '' })).status, 404, path);
    // As they are: `fetch` would shorten these before it sends them.
    for (const path of ['/posts/../../keys/x', '/media/%2e%2e/posts/first/index.md', '//posts/first', '/posts/first/../..\\keys']) assert.equal(await rawStatus(path), 404, path);
  });

  it('may be a plain text, whose signs are not HTML', async () => {
    const { url } = await make({ content: ['One <b>\n\nTwo'] });
    assert.ok((await (await ask(url, { token: '' })).text()).includes('<p>One &#60;b&#62;</p>\n<p>Two</p>'));
  });

  it('is refused when it is not one', async () => {
    const known = readdirSync(join(folder, 'posts'));
    for (const body of [entry({}), entry({ name: 'not a list' }), { type: ['h-event'], properties: { name: ['x'] } }, {}, [], entry({ name: ['x'.repeat(201)] }), entry({ name: ['x'], series: ['none'] }), entry({ name: ['x'], 'post-status': ['private'] }), { action: 'delete', url: blog.url }]) {
      await refusal(await send(body), 400, 'invalid_request');
    }
    await refusal(await ask(blog.endpoint, { method: 'POST', body: '{', headers: { 'content-type': 'application/json' } }), 400, 'invalid_request');
    await refusal(await ask(blog.endpoint, { method: 'POST', body: 'h=entry&content=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } }), 400, 'invalid_request');
    await refusal(await send(entry({ content: ['x'.repeat(11 * 1024 * 1024)] })), 413, 'invalid_request');
    assert.deepEqual(readdirSync(join(folder, 'posts')), known);
  });

  it('is made once when the same request comes again', async () => {
    const body = entry({ name: ['Sent twice'], content: ['x'], 'post-status': ['draft'] });
    const key = { 'idempotency-key': '"one-key"' };
    const answers = await Promise.all([send(body, key), send(body, key)]);
    assert.deepEqual(answers.map((response) => [response.status, response.headers.get('location')]), Array(2).fill([201, `${blog.url}/posts/sent-twice`]));
    const [one, two] = await Promise.all(answers.map((response) => response.json()));
    assert.deepEqual(one, two);
    await refusal(await send(entry({ name: ['Another'], content: ['x'] }), key), 422, 'invalid_request');
    assert.equal((await send(body)).headers.get('location'), `${blog.url}/posts/sent-twice-2`);
  });
});

it('a draft is shown at its preview address only, until an update publishes it', async () => {
  const { url, preview } = await make({ name: ['Not yet'], content: [{ html: '<p>Secret</p>' }], 'post-status': ['draft'] });
  assert.match(preview, new RegExp(`^${url}\\?preview=[0-9a-f]{32}$`));
  for (const address of [url, `${url}?preview=`, `${url}?preview=${'0'.repeat(32)}`]) {
    const response = await ask(address, { token: '' });
    assert.equal(response.status, 404);
    assert.ok(!(await response.text()).includes('Secret'));
  }
  assert.ok(!(await (await ask(blog.url, { token: '' })).text()).includes(url));
  const shown = await ask(preview, { token: '' });
  assert.equal(shown.status, 200);
  assert.equal(shown.headers.get('referrer-policy'), 'no-referrer');
  assert.ok((await shown.text()).includes('<p>Secret</p>'));
  assert.deepEqual((await source(url)).properties['post-status'], ['draft']);

  // Taking its status away does not publish it.
  assert.equal((await send({ action: 'update', url, delete: ['post-status'] })).status, 200);
  assert.equal((await ask(url, { token: '' })).status, 404);
  const published = await send({ action: 'update', url, replace: { 'post-status': ['published'] } });
  assert.deepEqual(await published.json(), { url });
  assert.equal((await ask(url, { token: '' })).status, 200);
});

describe('an update', () => {
  it('replaces, adds and takes away, and keeps the address', async () => {
    const { url } = await make({ name: ['Before'], summary: ['Short'], content: [{ html: '<p>1</p>', value: '1' }], category: ['a', 'b'], featured: [`${blog.url}/media/x.png`], 'post-status': ['draft'] });
    const made = (await source(url)).properties;
    assert.deepEqual(made.content, [{ html: '<p>1</p>', value: '1' }]);

    const answer = await send({ action: 'update', url, replace: { name: ['After'], content: [{ html: '<p>2</p>', value: '2' }] }, add: { category: ['b', 'c'] }, delete: ['summary', 'featured'] });
    assert.equal(answer.status, 200);
    assert.equal((await answer.json()).url, url);
    const { type, properties } = await source(url);
    assert.deepEqual(type, ['h-entry']);
    assert.deepEqual([properties.name, properties.content, properties.category, properties.summary, properties.featured], [['After'], [{ html: '<p>2</p>', value: '2' }], ['a', 'b', 'c'], undefined, undefined]);
    assert.deepEqual([properties['post-status'], properties.published, properties.url], [['draft'], made.published, [url]]);
    assert.notDeepEqual(properties.updated, made.updated);

    assert.equal((await send({ action: 'update', url, delete: { category: ['a', 'c'] } })).status, 200);
    const some = await (await ask(`${blog.endpoint}?q=source&url=${encodeURIComponent(url)}&properties[]=category&properties[]=name`)).json();
    assert.deepEqual(some, { properties: { name: ['After'], category: ['b'] } });
  });

  it('sees what was changed in the file by hand', async () => {
    const { url } = await make({ name: ['By hand'], content: [{ html: '<p>1</p>', value: '1' }] });
    const file = join(folder, 'posts', 'by-hand', 'index.md');
    writeFileSync(file, readFileSync(file, 'utf8').replace('title: "By hand"', 'title: By my hand').replace(/\n1$/, '\nChanged here'));
    const { properties } = await source(url);
    assert.deepEqual([properties.name, properties.content[0].value], [['By my hand'], 'Changed here']);
  });

  it('is refused for a post that is not there, and when it says nothing', async () => {
    const { url } = await make({ name: ['Stays'], content: ['x'] });
    for (const gone of [`${blog.url}/posts/none`, `${blog.url}/posts/..%2F..%2Fkeys`, 'https://elsewhere.example/posts/stays', 'nonsense']) {
      await refusal(await send({ action: 'update', url: gone, replace: { name: ['x'] } }), 400, 'invalid_request');
      await refusal(await ask(`${blog.endpoint}?q=source&url=${encodeURIComponent(gone)}`), 400, 'invalid_request');
    }
    for (const nothing of [{}, { replace: { name: 'x' } }, { replace: [] }, { delete: { category: 'x' } }]) await refusal(await send({ action: 'update', url, ...nothing }), 400, 'invalid_request');
    assert.deepEqual((await source(url)).properties.name, ['Stays']);
  });
});

it('the smallest version in the guide works as it is written', async () => {
  for (const page of ['blog-endpoint.md', 'blog-endpoint.zh-CN.md']) {
    const text = readFileSync(join(here, '..', '..', 'docs', 'integrating', page), 'utf8');
    const file = join(mkdtempSync(join(folder, 'smallest-')), 'micropub.mjs');
    writeFileSync(file, /```js\r?\n([\s\S]*?)```/.exec(text)[1]);
    const { micropub } = await import(pathToFileURL(file));
    rmSync(dirname(file), { recursive: true });
    const kept = [];
    const keep = (name) => async (what) => `https://example.com/${name}/${kept.push(what)}`;
    const site = { url: 'https://example.com', token: TOKEN, saveFile: keep('media'), savePost: keep('posts') };
    const call = (path, { token = TOKEN, ...init } = {}) => micropub(new Request(`https://example.com${path}`, { ...init, headers: { authorization: `Bearer ${token}` } }), site);

    await refusal(await micropub(new Request('https://example.com/micropub?q=config'), site), 401, 'unauthorized');
    await refusal(await call('/micropub?q=config', { token: 'wrong' }), 403, 'forbidden');
    const config = await (await call('/micropub?q=config')).json();
    assert.deepEqual([config['media-endpoint'], config['open-artifacts'].properties], ['https://example.com/micropub/media', []]);
    const form = new FormData();
    form.append('file', new Blob([PNG]), 'p1.png');
    assert.equal((await call('/micropub/media', { method: 'POST', body: form })).headers.get('location'), 'https://example.com/media/1');
    await refusal(await call('/micropub/media', { method: 'POST', body: 'x' }), 400, 'invalid_request');
    const made = await call('/micropub', { method: 'POST', body: JSON.stringify(entry({ name: ['T'], content: [{ html: '<p>x</p>', value: 'x' }] })) });
    assert.deepEqual([made.status, made.headers.get('location')], [201, 'https://example.com/posts/2']);
    await refusal(await call('/micropub', { method: 'POST', body: JSON.stringify({ action: 'update', url: 'https://example.com/posts/2', replace: {} }) }), 400, 'invalid_request');
    assert.deepEqual([Buffer.from(kept[0]), kept[1]], [PNG, { title: 'T', html: '<p>x</p>', markdown: 'x' }]);
  }
});

it('every JSON example in the guide is JSON, and the ones the blog answers are what it answers', async () => {
  const own = (await (await ask(`${blog.endpoint}?q=config`)).json())['open-artifacts'];
  for (const page of ['blog-endpoint.md', 'blog-endpoint.zh-CN.md']) {
    const text = readFileSync(join(here, '..', '..', 'docs', 'integrating', page), 'utf8');
    const examples = [...text.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((match) => JSON.parse(match[1]));
    assert.equal(examples.length, 5);
    const described = examples.find((example) => example['open-artifacts'])['open-artifacts'];
    assert.deepEqual(Object.keys(described), Object.keys(own));
    // The post, its update and what comes back are taken as they stand in the guide, but for the address of this blog.
    const [post, , change] = examples;
    const url = (await send(post)).headers.get('location');
    assert.equal((await send({ ...change, url })).status, 200);
    const { properties } = await source(url);
    assert.deepEqual([properties.name, properties.content, properties.summary, properties.category], [change.replace.name, change.replace.content, undefined, post.properties.category]);
  }
});

it('nothing it wrote is outside its folders', () => {
  assert.deepEqual(readdirSync(folder).sort(), ['keys', 'media', 'posts']);
  for (const slug of readdirSync(join(folder, 'posts'))) assert.deepEqual(readdirSync(join(folder, 'posts', slug)).sort(), ['index.html', 'index.md']);
});
