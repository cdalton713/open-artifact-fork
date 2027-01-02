#!/usr/bin/env node
/**
 * A small blog with a Micropub endpoint, which Open Artifacts can send docs to. One file, no dependencies:
 *
 *   BLOG_TOKEN=<a long random text> node examples/blog-endpoint/server.mjs [--data <folder>] [--port <port>] [--url <address>]
 *
 * `createBlog` is the part to copy: its `handle` takes a `Request` and answers a `Response`, as a route of most web
 * frameworks does. Below it is only what Node needs to serve that. The interface is described in
 * docs/integrating/blog-endpoint.md.
 *
 * In the data folder:
 *
 *   posts/<slug>/index.md     front matter and the text as Markdown, what a site generator would build a page from
 *   posts/<slug>/index.html   the same text as HTML, which this blog shows: rendering Markdown would take a library
 *   media/<random>.<type>     pictures and videos
 *   keys/<hash>.json          which post an Idempotency-Key made
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const MB = 1024 * 1024;
const PICTURES = { types: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'], maxBytes: 5 * MB, maxWidth: 2400 };
const VIDEOS = { types: ['video/mp4', 'video/webm'], maxBytes: 25 * MB };
const TEXT_MAX = 10 * MB;
const TITLE_MAX = 200;
/** A field of this blog's own. Open Artifacts shows it in its form and sends the choice's id as the property `series`. */
const SERIES = [{ id: 'notes', label: 'Notes' }, { id: 'guides', label: 'Guides' }];
/** The properties an update may change. The specification asks to leave out the ones a site does not know. */
const CHANGEABLE = ['name', 'summary', 'content', 'category', 'featured', 'series', 'post-status'];

/** The files it takes, told by their first bytes. A name and a declared type are only what the sender says. */
const KINDS = [
  { type: 'image/png', ext: 'png', head: /^\x89PNG\r\n\x1a\n/ },
  { type: 'image/jpeg', ext: 'jpg', head: /^\xff\xd8\xff/ },
  { type: 'image/gif', ext: 'gif', head: /^GIF8[79]a/ },
  { type: 'image/webp', ext: 'webp', head: /^RIFF[^]{4}WEBP/ },
  // Sound, QuickTime and some still pictures share the container of MP4: their brand says so.
  { type: 'video/mp4', ext: 'mp4', head: /^[^]{4}ftyp(?!qt|M4A|M4B|hei|hev|mif1|msf1|avi[fs])/ },
  { type: 'video/webm', ext: 'webm', head: /^\x1a\x45\xdf\xa3[^]{0,48}webm/ },
];

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const sha256 = (value) => createHash('sha256').update(value).digest();
const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

/** An answer other than success, in the shape the specification gives errors. */
class Refusal extends Error {
  constructor(status, error, description, headers) {
    super(description);
    this.response = json(status, { error, error_description: description }, headers);
  }
}
const invalid = (description) => new Refusal(400, 'invalid_request', description);

/** All of a request's body. One that is too large is read to its end but not kept: cut off, the sender would not see why. */
async function bytesOf(request, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body ?? []) if ((size += chunk.length) <= max) chunks.push(chunk);
  if (size > max) throw new Refusal(413, 'invalid_request', `At most ${max} bytes are taken.`);
  return Buffer.concat(chunks);
}

/** The end of an address: letters and digits of any language, and dashes. No dot and no slash, so it is never a path. */
const slugFrom = (text) => [...text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')].slice(0, 60).join('').replace(/^-+|-+$/g, '');

/** What a post keeps of the properties it was sent, each of them checked. */
function fieldsOf(properties) {
  if (!isRecord(properties) || Object.values(properties).some((values) => !Array.isArray(values))) throw invalid('properties: an object whose values are arrays.');
  // A picture may come as {"value": <address>, "alt": <text>} too.
  const texts = (name) => (properties[name] ?? []).map((value) => (isRecord(value) ? value.value : value)).filter((value) => typeof value === 'string' && value.trim());
  const [title = ''] = texts('name');
  if ([...title].length > TITLE_MAX) throw invalid(`name: at most ${TITLE_MAX} characters.`);
  // Refused, not published: a status this blog does not know may well mean "not for everyone".
  const [status = 'published'] = texts('post-status');
  if (status !== 'draft' && status !== 'published') throw invalid('post-status: draft or published.');
  const [series] = texts('series');
  if (series && !SERIES.some((choice) => choice.id === series)) throw invalid(`series: ${SERIES.map((choice) => choice.id).join(' or ')}.`);
  // Content is {"html", "value"}, or a plain text from a simpler app.
  const content = properties.content?.[0];
  const [text = ''] = texts('content');
  const html = isRecord(content) && typeof content.html === 'string' ? content.html : text.split(/\n{2,}/).filter(Boolean).map((part) => `<p>${escapeHtml(part)}</p>`).join('\n');
  return { title, summary: texts('summary')[0], tags: texts('category'), cover: texts('featured')[0], series, draft: status === 'draft', markdown: text, html };
}

const STYLE = 'body{max-width:44rem;margin:3rem auto;padding:0 1rem;font:1rem/1.6 system-ui}img,video{max-width:100%;height:auto}';

/**
 * @param {{ token: string, folder: string, base: string }} options `base`: the blog's own address, `https://blog.example.com`
 * @returns {{ handle(request: Request): Promise<Response> }}
 */
export function createBlog({ token, folder, base }) {
  const [posts, media, keys] = ['posts', 'media', 'keys'].map((name) => join(folder, name));
  const ready = Promise.all([posts, media, keys].map((path) => mkdir(path, { recursive: true })));

  // ---- posts on disk -------------------------------------------------------------------------------------------------

  const addressOf = (post) => `${base}/posts/${encodeURIComponent(post.slug)}`;
  const slugAt = (pathname) => {
    try {
      return /^\/posts\/([\p{L}\p{M}\p{N}-]+)$/u.exec(decodeURIComponent(pathname))?.[1];
    } catch {
      return undefined; // Not an encoded text at all.
    }
  };

  async function save({ slug, markdown, html, ...front }) {
    // JSON is YAML too, and no title can break out of its line in it.
    const lines = Object.entries(front).filter(([, value]) => value !== undefined).map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
    await writeFile(join(posts, slug, 'index.html'), html);
    await writeFile(join(posts, slug, 'index.md'), `---\n${lines.join('\n')}\n---\n\n${markdown}`);
  }

  async function load(slug) {
    const text = slug && (await readFile(join(posts, slug, 'index.md'), 'utf8').catch(() => undefined));
    const [, front, markdown] = (text && /^---\r?\n([^]*?)\r?\n---\r?\n(?:\r?\n)?([^]*)$/.exec(text)) || [];
    if (front === undefined) return undefined;
    const post = { slug, title: '', tags: [], draft: true, markdown, html: await readFile(join(posts, slug, 'index.html'), 'utf8').catch(() => '') };
    for (const line of front.split(/\r?\n/)) {
      const [, name, value] = /^(title|summary|tags|cover|series|draft|date|updated|preview): *(.*)$/.exec(line) ?? [];
      // Someone may have edited the file by hand, without quotes.
      if (name) try { post[name] = JSON.parse(value); } catch { post[name] = value; }
    }
    return post;
  }

  /** A folder of its own for a new post; making it is what settles whose name it is. */
  async function newSlug(wanted) {
    const name = slugFrom(wanted) || `post-${randomBytes(4).toString('hex')}`;
    for (let n = 1; ; n++) {
      const slug = n === 1 ? name : `${name}-${n}`;
      try {
        await mkdir(join(posts, slug));
        return slug;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
  }

  /** A post as Micropub writes it. `content` is what the files hold now, so an edit made here by hand shows. */
  function propertiesOf(post) {
    const all = {
      name: [post.title], summary: [post.summary], content: [{ html: post.html, value: post.markdown }], category: [post.tags].flat(), featured: [post.cover], series: [post.series],
      'post-status': [post.draft ? 'draft' : 'published'], published: [post.date], updated: [post.updated], url: [addressOf(post)],
    };
    return Object.fromEntries(Object.entries(all).map(([name, values]) => [name, values.filter(Boolean)]).filter(([, values]) => values.length));
  }

  // ---- Micropub ------------------------------------------------------------------------------------------------------

  function checkToken(request) {
    const given = /^Bearer +(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
    if (!given) throw new Refusal(401, 'unauthorized', 'Send the token as Authorization: Bearer <token>.', { 'www-authenticate': 'Bearer' });
    // Hashes are of one length, which timingSafeEqual needs. A plain === would take longer the more of a guess is right.
    if (!timingSafeEqual(sha256(given), sha256(token))) throw new Refusal(403, 'forbidden', 'This token is not accepted.');
  }

  const config = {
    'media-endpoint': `${base}/micropub/media`,
    'open-artifacts': {
      v: 1,
      label: 'Example blog',
      body: 'markdown',
      pictures: PICTURES,
      videos: VIDEOS,
      titleMax: TITLE_MAX,
      properties: ['summary', 'category', 'featured', 'mp-slug', 'post-status'],
      update: 'replace',
      idempotency: true,
      fields: [{ name: 'series', label: 'Series', type: 'choice', choices: SERIES }],
    },
  };

  const postAt = async (url) => {
    const address = URL.canParse(url) ? new URL(url) : undefined;
    const post = address?.origin === base ? await load(slugAt(address.pathname)) : undefined;
    if (!post) throw invalid('The post with the requested URL was not found.');
    return post;
  };

  async function query(params) {
    const q = params.get('q');
    if (q === 'config') return json(200, config);
    if (q !== 'source') throw invalid('q: config or source.');
    const properties = propertiesOf(await postAt(params.get('url')));
    const wanted = [...params.getAll('properties'), ...params.getAll('properties[]')];
    if (!wanted.length) return json(200, { type: ['h-entry'], properties });
    return json(200, { properties: Object.fromEntries(Object.entries(properties).filter(([name]) => wanted.includes(name))) });
  }

  /** Where the post is. Nobody can open a draft there, so its answer has the address that shows it, too. */
  const answer = (status, post) =>
    json(status, { url: addressOf(post), ...(post.draft ? { preview: `${addressOf(post)}?preview=${post.preview}` } : {}) }, status === 201 ? { location: addressOf(post) } : {});

  async function create(body, bytes, key) {
    if (![body.type ?? 'h-entry'].flat().includes('h-entry')) throw invalid('type: h-entry is all that is made here.');
    const fields = fieldsOf(body.properties);
    if (!fields.title && !fields.html) throw invalid('A post needs a name or content.');
    // The same key with the same request is the same post, sent again because the answer was lost.
    const file = key && join(keys, `${sha256(key).toString('hex')}.json`);
    const request = sha256(bytes).toString('hex');
    const before = file && (await readFile(file, 'utf8').then(JSON.parse, () => undefined));
    if (before && before.request !== request) throw new Refusal(422, 'invalid_request', 'This Idempotency-Key was sent with another post.');
    const again = before && (await load(before.slug));
    if (again) return answer(201, again);
    const [wanted] = body.properties['mp-slug'] ?? [];
    const slug = await newSlug(typeof wanted === 'string' && wanted ? wanted : fields.title);
    const date = new Date().toISOString();
    const post = { slug, ...fields, date, updated: date, preview: randomBytes(16).toString('hex') };
    await save(post);
    if (file) await writeFile(file, JSON.stringify({ request, slug }));
    return answer(201, post);
  }

  async function update({ url, replace = {}, add = {}, delete: remove = [] }) {
    if (!isRecord(replace) || !isRecord(add) || (!isRecord(remove) && !Array.isArray(remove))) throw invalid('replace and add: objects. delete: an array or an object.');
    if (![replace, add, remove].some((part) => Object.keys(part).length)) throw invalid('An update needs replace, add or delete.');
    if (![replace, add, isRecord(remove) ? remove : {}].flatMap(Object.values).every(Array.isArray)) throw invalid('Every value of replace, add and delete is an array.');
    const post = await postAt(url);
    const properties = propertiesOf(post);
    for (const name of CHANGEABLE) {
      const own = (part) => (Object.hasOwn(part, name) ? part[name] : []);
      if (Object.hasOwn(replace, name)) properties[name] = replace[name];
      if (Array.isArray(remove) && remove.includes(name)) delete properties[name];
      const left = (properties[name] ?? []).filter((value) => Array.isArray(remove) || !own(remove).includes(value));
      properties[name] = [...left, ...own(add).filter((value) => !left.includes(value))];
    }
    // Without a status a post would be public: a draft becomes that only when an update says "published".
    if (!properties['post-status'].length) properties['post-status'] = [post.draft ? 'draft' : 'published'];
    // The slug stays, whatever the title is now: links to the post must go on working.
    const changed = { ...post, ...fieldsOf(properties), updated: new Date().toISOString() };
    await save(changed);
    return answer(200, changed);
  }

  /** Changes go one after the other: two for the same post, or with the same key, must not pass each other. */
  let last = Promise.resolve();
  const inTurn = (change) => (last = last.then(change, change));

  async function change(request) {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) throw invalid('Send JSON, as application/json.');
    const bytes = await bytesOf(request, TEXT_MAX);
    let body;
    try {
      body = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw invalid('The body is not JSON.');
    }
    if (!isRecord(body)) throw invalid('The body is a JSON object.');
    if (body.action === undefined) return inTurn(() => create(body, bytes, request.headers.get('idempotency-key')));
    if (body.action === 'update') return inTurn(() => update(body));
    throw invalid('action: update is all that is done here.');
  }

  async function upload(request) {
    const bytes = await bytesOf(request, VIDEOS.maxBytes + MB);
    const form = await new Response(bytes, { headers: { 'content-type': request.headers.get('content-type') ?? '' } }).formData().catch(() => undefined);
    const file = form?.get('file');
    if (!file || typeof file === 'string') throw invalid('Send multipart/form-data with one part named file.');
    const data = Buffer.from(await file.arrayBuffer());
    const head = data.toString('latin1', 0, 64);
    const kind = KINDS.find((one) => one.head.test(head));
    if (!kind) throw invalid('Only PNG, JPEG, GIF, WebP, MP4 and WebM files are taken.');
    const { maxBytes } = kind.type.startsWith('video/') ? VIDEOS : PICTURES;
    if (data.length > maxBytes) throw new Refusal(413, 'invalid_request', `A file of this type has at most ${maxBytes} bytes.`);
    // Its name is ours: the sender's could be a path, and one that can be guessed would show the pictures of a draft.
    const name = `${randomUUID()}.${kind.ext}`;
    await writeFile(join(media, name), data, { flag: 'wx' });
    return new Response(null, { status: 201, headers: { location: `${base}/media/${name}` } });
  }

  // ---- what readers see ----------------------------------------------------------------------------------------------

  /**
   * The HTML of a post came from outside and is shown as it was stored. This policy is what makes that harmless: no
   * script, form, frame or style in it works, and it loads nothing but this blog's own pictures and videos. A real site
   * should clean the HTML with its own library as well, or build the page from the Markdown.
   */
  const policy = `default-src 'none'; img-src ${base}; media-src ${base}; style-src 'sha256-${sha256(STYLE).toString('base64')}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox allow-popups`;
  const page = (status, title, body) =>
    new Response(`<!doctype html>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width">\n<title>${escapeHtml(title)}</title>\n<style>${STYLE}</style>\n${body}\n`, {
      status,
      // No referrer: a link in a draft must not hand its preview address on.
      headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' },
    });
  const nothing = () => page(404, 'Not found', '<h1>Not found</h1>');

  async function showPost(slug, key) {
    const post = await load(slug);
    // A draft is "not found", not "forbidden", which would say that it exists.
    if (!post || (post.draft && !(key && post.preview && timingSafeEqual(sha256(key), sha256(post.preview))))) return nothing();
    const cover = post.cover ? `<p><img src="${escapeHtml(post.cover)}" alt=""></p>\n` : '';
    const tags = [post.tags].flat().map((tag) => `#${escapeHtml(tag)}`).join(' ');
    return page(200, post.title || 'Untitled', `<h1>${escapeHtml(post.title)}</h1>\n<p>${post.draft ? 'Draft' : escapeHtml(String(post.date).slice(0, 10))} ${tags}</p>\n${cover}<article>\n${post.html}\n</article>`);
  }

  async function showList() {
    const all = await Promise.all((await readdir(posts)).map(load));
    const shown = all.filter((post) => post && !post.draft).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return page(200, 'Example blog', `<h1>Example blog</h1>\n<ul>\n${shown.map((post) => `<li><a href="${addressOf(post)}">${escapeHtml(post.title || 'Untitled')}</a></li>`).join('\n')}\n</ul>`);
  }

  async function showFile(name, range) {
    const kind = KINDS.find((one) => name.endsWith(`.${one.ext}`));
    const data = await readFile(join(media, name)).catch(() => undefined);
    if (!kind || !data) return nothing();
    const headers = { 'content-type': kind.type, 'x-content-type-options': 'nosniff', 'cache-control': 'public, max-age=31536000, immutable', 'accept-ranges': 'bytes' };
    // Safari plays a video only from a server that answers a part of it.
    const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(range ?? '') ?? [];
    if (from === undefined) return new Response(data, { headers });
    const end = Math.min(to ? Number(to) : Infinity, data.length - 1);
    if (Number(from) > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${data.length}` } });
    return new Response(data.subarray(Number(from), end + 1), { status: 206, headers: { ...headers, 'content-range': `bytes ${from}-${end}/${data.length}` } });
  }

  async function handle(request) {
    await ready;
    const { pathname, searchParams } = new URL(request.url);
    const reads = request.method === 'GET' || request.method === 'HEAD';
    if (pathname === '/micropub' || pathname === '/micropub/media') {
      try {
        // First of all, before anything of the request is read.
        checkToken(request);
        if (request.method === 'POST') return await (pathname === '/micropub' ? change(request) : upload(request));
        if (reads && pathname === '/micropub') return await query(searchParams);
        throw new Refusal(405, 'invalid_request', 'This address does not take that method.');
      } catch (error) {
        if (error instanceof Refusal) return error.response;
        throw error;
      }
    }
    if (!reads) return nothing();
    if (pathname === '/') return showList();
    const [, name] = /^\/media\/([0-9a-f-]{36}\.[a-z0-9]{3,4})$/.exec(pathname) ?? [];
    return name ? showFile(name, request.headers.get('range')) : showPost(slugAt(pathname), searchParams.get('preview'));
  }

  return { handle };
}

// ---- Node ------------------------------------------------------------------------------------------------------------

/** Serves a blog on this computer only. `url` is its address for others, when a server with https stands in front. */
export async function startBlog({ token, folder, port = 0, url }) {
  if (!token || token.length < 16) throw new Error('Set BLOG_TOKEN to a random text of 16 characters or more, such as the output of: openssl rand -hex 32');
  const server = createServer();
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const base = url ? new URL(url).origin : `http://127.0.0.1:${server.address().port}`;
  const blog = createBlog({ token, folder: resolve(folder), base });
  server.on('request', async (req, res) => {
    const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Readable.toWeb(req);
    let response;
    try {
      const headers = Object.entries(req.headers).filter(([, value]) => typeof value === 'string');
      response = await blog.handle(new Request(base + req.url, { method: req.method, headers, ...(body ? { body, duplex: 'half' } : {}) }));
    } catch (error) {
      console.error(error);
      response = json(500, { error: 'server_error', error_description: 'Something went wrong here.' });
    }
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
    // What was refused unread is read and dropped, or the sender loses the connection before it sees the answer.
    if (body && !body.locked) await body.pipeTo(new WritableStream()).catch(() => undefined);
  });
  return { url: base, endpoint: `${base}/micropub`, close: () => new Promise((done) => (server.close(done), server.closeAllConnections())) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { data: { type: 'string', default: 'blog-data' }, port: { type: 'string', default: '8787' }, url: { type: 'string' } } });
  try {
    const blog = await startBlog({ token: process.env.BLOG_TOKEN, folder: values.data, port: Number(values.port), url: values.url });
    console.log(`The blog: ${blog.url}\nIts Micropub endpoint: ${blog.endpoint}\nIts posts: ${resolve(values.data)}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
