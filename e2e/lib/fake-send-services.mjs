// The services a doc is sent to (packages/daemon/src/send/providers), for tests: a WeChat Official Account, Feishu (and
// Lark), Google with Drive and a site that speaks Micropub, each a small HTTP server on 127.0.0.1 with a state of its own.
// Unit and e2e tests use the same one. Nothing here talks to any other host.
//
// Each checks what the real one checks, as its public documentation says: a token that is known and not over, a
// picture's bytes and size, media ids it gave out itself, a sign-in's one-time code, PKCE verifier and redirect
// address, a refresh token that works once (Feishu), an upload's declared size. What it is asked is kept in `requests`
// (method, path without the query, the query, headers, the parsed body).
//
// A sign-in's authorize page answers with a redirect straight back to the caller, so a browser under test signs in by
// opening it.
//
// To break something, `path` being the end of a request's path (`draft/add`) or a pattern of it:
//
//   fake.fail(path, {errcode: 45009})             the next request there is answered with this instead
//   fake.fail(path, {...}, {status: 403, times: 2})
//   fake.drop(path)                               the next request is read, does what it asks, and its connection is cut
//   fake.drop(path, {made: false})                … and does nothing (a function instead: does that)
//   const held = fake.hold(path)                  the next request waits: `await held.arrived`, then `held.release()`
//
// Point the daemon at them with the `apiBase` setting (WeChat), the `endpoint` setting (the site),
// `OPEN_ARTIFACTS_SEND_FEISHU_URL` and `OPEN_ARTIFACTS_SEND_GOOGLE_URL` (`startFakeSendServices()` answers these as `env`).
//
// Types: fake-send-services.d.mts.

import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

const id = (prefix = '', bytes = 9) => prefix + randomBytes(bytes).toString('hex');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const challengeOf = (verifier) => createHash('sha256').update(verifier).digest('base64url');
const characters = (text) => [...String(text ?? '')].length;

/** What a file is, by its first bytes. */
function kindOf(bytes) {
  const starts = (...head) => head.every((b, i) => bytes[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'png';
  if (starts(0xff, 0xd8, 0xff)) return 'jpg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'gif';
  if (starts(0x42, 0x4d)) return 'bmp';
  if (starts(0x50, 0x4b, 0x03, 0x04)) return 'zip';
  if (bytes.toString('latin1', 4, 8) === 'ftyp') return 'mp4';
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) return 'webm';
  return 'unknown';
}

/** The parsed body of a request: `json`, `form` (a list of its parts) or `fields`. */
async function parseBody(type, bytes) {
  if (/^application\/json/i.test(type)) {
    try {
      return { json: JSON.parse(bytes.toString('utf8')) };
    } catch {
      return {};
    }
  }
  if (/^application\/x-www-form-urlencoded/i.test(type)) return { fields: Object.fromEntries(new URLSearchParams(bytes.toString('utf8'))) };
  if (/^multipart\/form-data/i.test(type)) {
    const form = await new Response(bytes, { headers: { 'content-type': type } }).formData();
    const parts = [];
    for (const [name, value] of form) {
      if (typeof value === 'string') parts.push({ name, value });
      else parts.push({ name, filename: value.name, type: value.type, bytes: Buffer.from(await value.arrayBuffer()) });
    }
    return { form: parts };
  }
  return {};
}

/** Whether a request is the one meant by the end of its path (or a pattern of it), and its method when one is given. */
const matches = ({ path, method }, request) => (typeof path === 'string' ? request.path.endsWith(path) : path.test(request.path)) && (!method || method === request.method);

/** A server that keeps what it is asked and can be told to fail; `answer(request)` answers `{status, json, headers, text, bytes}`. */
async function serve(answer) {
  const requests = [];
  const orders = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    try {
      for await (const chunk of req) chunks.push(chunk);
    } catch {
      return; // the caller went away
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    const bytes = Buffer.concat(chunks);
    const request = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, bytes, ip: '127.0.0.1', ...(await parseBody(req.headers['content-type'] ?? '', bytes)) };
    requests.push(request);
    const at = orders.findIndex((order) => matches(order, request));
    const order = at < 0 ? undefined : orders[at];
    if (order && --order.times <= 0) orders.splice(at, 1);
    if (order?.kind === 'hold') {
      order.arrive(request);
      await order.released;
    }
    let reply;
    try {
      if (order?.kind === 'fail') reply = { status: order.status, json: order.body, headers: order.headers };
      else if (order?.kind === 'drop' && order.made !== true) reply = (order.made && order.made(request)) || {};
      else reply = await answer(request);
    } catch (error) {
      reply = { status: 500, text: `the fake broke: ${error?.stack ?? error}` };
    }
    if (order?.kind === 'drop') return void res.destroy();
    if (res.destroyed) return;
    const body = reply.json !== undefined ? JSON.stringify(reply.json) : (reply.bytes ?? reply.text ?? '');
    res.writeHead(reply.status ?? 200, { 'content-type': reply.json !== undefined ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(body), ...reply.headers });
    res.end(body);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    requests,
    /** The requests whose path ends with `path`. */
    asked: (path, method) => requests.filter((request) => matches({ path, method }, request)),
    fail(path, body, { status = 200, times = 1, method, headers } = {}) {
      orders.push({ kind: 'fail', path, body, status, times, method, headers });
    },
    drop(path, { made = true, times = 1, method } = {}) {
      orders.push({ kind: 'drop', path, made, times, method });
    },
    hold(path, { method } = {}) {
      const order = { kind: 'hold', path, times: 1, method };
      const arrived = new Promise((resolve) => (order.arrive = resolve));
      let release;
      order.released = new Promise((resolve) => (release = resolve));
      orders.push(order);
      return { arrived, release };
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

// ---- WeChat ---------------------------------------------------------------------------------------------------------

/**
 * A WeChat Official Account's API.
 * @param {import('./fake-send-services.d.mts').FakeWechatOptions} [options]
 * @returns {Promise<import('./fake-send-services.d.mts').FakeWechat>}
 */
export async function startFakeWechat(options = {}) {
  const appId = options.appId ?? 'wx0123456789abcdef';
  const appSecret = options.appSecret ?? id('wechat-secret-', 12);
  const state = { ip: options.ip ?? '203.0.113.7', allowed: options.allowed ?? true, thumbOnly: options.thumbOnly ?? false, comments: options.comments ?? true, removes: options.removes ?? [], lowers: options.lowers ?? false };
  /** token → when it ends (ms) */
  const tokens = new Map();
  const drafts = new Map();
  const materials = new Map();
  const pictures = new Map();
  let current = null;
  const no = (errcode, errmsg) => ({ json: { errcode, errmsg: `${errmsg} rid: ${id('', 4)}` } });
  const ok = (value = {}) => ({ json: { errcode: 0, errmsg: 'ok', ...value } });

  /** What is wrong with an article, or the draft it makes. */
  function articleOf(article) {
    if (typeof article !== 'object' || article === null || Array.isArray(article)) return { refusal: no(47001, 'data format error') };
    if (!article.title) return { refusal: no(45003, 'title is empty') };
    if (characters(article.title) > 64) return { refusal: no(45003, 'title size out of limit') };
    if (characters(article.author) > 16) return { refusal: no(45110, 'author size out of limit') };
    if (characters(article.digest) > 120) return { refusal: no(45004, 'description size out of limit') };
    const seen = String(article.content ?? '').replace(/<[^>]*>/g, '');
    if (Buffer.byteLength(article.content ?? '') >= 1024 * 1024 || characters(seen) > 50_000) return { refusal: no(45002, 'content size out of limit') };
    if (!article.content) return { refusal: no(44004, 'empty content') };
    if (Buffer.byteLength(article.content_source_url ?? '') > 1024) return { refusal: no(45005, 'url size out of limit') };
    if (article.content_source_url && !/^https?:\/\//.test(article.content_source_url)) return { refusal: no(41039, 'invalid content_source_url') };
    const cover = materials.get(article.thumb_media_id);
    if (!cover || (state.thumbOnly && cover.type !== 'thumb')) return { refusal: no(40007, 'invalid media_id') };
    if (article.need_open_comment && !state.comments) return { refusal: no(88000, 'without comment privilege') };
    // As the real one does: it refuses the text for a link to a page of its own that is no album and no article there is
    // (here an article with `gone` in its address is none) or to a place in the page, and takes any other link out.
    const links = [...article.content.matchAll(/<a\b[^>]*?\bhref="([^"]*)"/gi)].map(([, href]) => href.replace(/&amp;/g, '&'));
    const own = (href) => /^https?:\/\/mp\.weixin\.qq\.com(?:[/?#]|$)/i.test(href);
    const opens = (href) => /^https?:\/\/mp\.weixin\.qq\.com\/(?:s[/?]|mp\/appmsgalbum\?)/i.test(href) && !/gone/.test(href);
    if (links.some((href) => href.startsWith('#') || (own(href) && !opens(href)))) return { refusal: no(45166, 'invalid content hint: [x]') };
    // Parts of an SVG it does not take go too, without a word, and it may write the rest in lower case.
    const taken = (content) => {
      const left = state.removes.reduce((text, name) => text.replace(new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`, 'gi'), ''), content);
      return state.lowers ? left.replace(/<[a-z][^>]*>|<\/[a-z]+>/gi, (tag) => tag.replace(/^<\/?\w+|\s[\w:-]+(?==")/g, (name) => name.toLowerCase())) : left;
    };
    // Scripts go, and so does a picture that is not at WeChat.
    const content = article.content.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<img\b[^>]*>/gi, (tag) => {
      const src = /\bsrc="([^"]*)"/.exec(tag)?.[1]?.replace(/&amp;/g, '&');
      return src && pictures.has(src) ? tag : '';
    }).replace(/<a\b[^>]*?\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (tag, href, words) => (own(href) ? tag : words));
    return { article: { ...article, content: taken(content) } };
  }

  const fake = await serve((request) => {
    const path = request.path.replace(/^.*\/cgi-bin\//, '');
    const part = request.form?.find((item) => item.name === 'media');
    if (path === 'stable_token') {
      const { grant_type, appid, secret, force_refresh } = request.json ?? {};
      if (grant_type !== 'client_credential') return no(40002, 'invalid grant_type');
      if (appid !== appId) return no(40013, 'invalid appid');
      if (secret !== appSecret) return no(40125, 'invalid appsecret');
      if (!state.allowed) return no(40164, `invalid ip ${state.ip} ipv6 ::ffff:${state.ip}, not in whitelist`);
      // The same token until it is nearly over.
      if (!current || force_refresh || tokens.get(current) - Date.now() < 300_000) {
        current = id('wechat-token-', 24);
        tokens.set(current, Date.now() + 7200_000);
      }
      return { json: { access_token: current, expires_in: Math.round((tokens.get(current) - Date.now()) / 1000) } };
    }
    const token = request.query.access_token;
    if (!token) return no(41001, 'access_token missing');
    if (!tokens.has(token)) return no(40001, 'invalid credential, access_token is invalid or not latest');
    if (tokens.get(token) <= Date.now()) return no(42001, 'access_token expired');
    if (path === 'media/uploadimg') {
      if (!part?.bytes || !part.filename || !request.headers['content-length']) return no(41005, 'media data missing');
      const kind = kindOf(part.bytes);
      if ((kind !== 'png' && kind !== 'jpg') || !/\.(png|jpe?g)$/i.test(part.filename)) return no(40005, 'invalid file type');
      if (part.bytes.length >= 1024 * 1024) return no(40009, 'invalid image size');
      const url = `http://mmbiz.qpic.cn/mmbiz_${kind}/${sha256(part.bytes).slice(0, 40)}/0?wx_fmt=${kind}&from=appmsg`;
      pictures.set(url, part.bytes);
      return { json: { url } };
    }
    if (path === 'material/add_material') {
      const { type } = request.query;
      if (!part?.bytes || !part.filename) return no(41005, 'media data missing');
      const kind = kindOf(part.bytes);
      if (type !== 'image' && type !== 'thumb') return no(40004, 'invalid media type');
      if (type === 'thumb' ? kind !== 'jpg' : !['png', 'jpg', 'gif', 'bmp'].includes(kind)) return no(40005, 'invalid file type');
      if (part.bytes.length > (type === 'thumb' ? 64 * 1024 : 10 * 1024 * 1024)) return no(type === 'thumb' ? 45001 : 40009, 'media size out of limit');
      const mediaId = id(`${type}-`, 16);
      const url = `http://mmbiz.qpic.cn/mmbiz_${kind}/${sha256(part.bytes).slice(0, 40)}/0?wx_fmt=${kind}`;
      materials.set(mediaId, { type, bytes: part.bytes, url });
      return { json: type === 'image' ? { media_id: mediaId, url } : { media_id: mediaId } };
    }
    if (path === 'draft/add') {
      if (!Array.isArray(request.json?.articles) || request.json.articles.length !== 1) return no(47001, 'data format error');
      const made = articleOf(request.json.articles[0]);
      if (made.refusal) return made.refusal;
      const mediaId = id('draft-', 16);
      drafts.set(mediaId, made.article);
      return { json: { media_id: mediaId } };
    }
    if (path === 'draft/update') {
      const { media_id, index, articles } = request.json ?? {};
      if (!drafts.has(media_id)) return no(40007, 'invalid media_id');
      if (index !== 0) return no(40114, 'invalid index');
      const made = articleOf(articles);
      if (made.refusal) return made.refusal;
      drafts.set(media_id, made.article);
      return ok();
    }
    if (path === 'draft/get') {
      const draft = drafts.get(request.json?.media_id);
      return draft ? { json: { news_item: [draft] } } : no(40007, 'invalid media_id');
    }
    // Publishing among them: a test looks that it was never asked for.
    return no(48001, 'api unauthorized');
  });

  return Object.assign(fake, {
    appId,
    appSecret,
    drafts,
    materials,
    pictures,
    state,
    /** The tokens it gave, to look for in what the daemon says. */
    tokens: () => [...tokens.keys()],
    /** Every token is over: 42001. */
    expireTokens() {
      for (const token of tokens.keys()) tokens.set(token, 0);
      current = null;
    },
    /** Every token is forgotten: 40001. */
    forgetTokens() {
      tokens.clear();
      current = null;
    },
    /** The person published or deleted a draft on the account's site. */
    removeDraft: (mediaId) => drafts.delete(mediaId),
    /** The person deleted a picture from the account's materials. */
    removeMaterial: (mediaId) => materials.delete(mediaId),
  });
}

// ---- a sign-in: what Feishu and Google share ------------------------------------------------------------------------

/** One-time codes, and what each was asked with. */
function codes() {
  const kept = new Map();
  return {
    /** The redirect of an authorize page back to `redirect_uri`. */
    grant(query, refuse, scope) {
      const back = new URL(query.redirect_uri);
      if (query.state) back.searchParams.set('state', query.state);
      if (refuse) back.searchParams.set('error', 'access_denied');
      else {
        const code = id('code-', 16);
        kept.set(code, { ...query, scope, used: false });
        back.searchParams.set('code', code);
      }
      return { status: 302, headers: { location: back.href } };
    },
    /** `missing`, `used`, `redirect` or `verifier` when a code may not be exchanged, else what it was asked with. */
    take({ code, redirect_uri, code_verifier }) {
      const asked = kept.get(code);
      if (!asked) return 'missing';
      if (asked.used) return 'used';
      if (asked.redirect_uri !== redirect_uri) return 'redirect';
      if (!code_verifier || challengeOf(code_verifier) !== asked.code_challenge) return 'verifier';
      asked.used = true;
      return asked;
    },
  };
}

// ---- Feishu ---------------------------------------------------------------------------------------------------------

/**
 * Feishu's (or Lark's) sign-in, media upload and import API.
 * @param {import('./fake-send-services.d.mts').FakeFeishuOptions} [options]
 * @returns {Promise<import('./fake-send-services.d.mts').FakeFeishu>}
 */
export async function startFakeFeishu(options = {}) {
  const appId = options.appId ?? 'cli_0123456789abcdef';
  const appSecret = options.appSecret ?? id('feishu-secret-', 12);
  const state = { refuse: false, polls: options.polls ?? 1, jobStatus: 0, jobError: 'success', extra: [], name: options.name ?? 'Zhang San', redirects: options.redirects ?? null };
  const folders = new Set(options.folders ?? ['']);
  folders.add('');
  const grants = codes();
  const access = new Map();
  /** refresh token → used */
  const refresh = new Map();
  const files = new Map();
  const tickets = new Map();
  const docs = new Map();
  const no = (code, msg, status = 400) => ({ status, json: { code, msg, error: { log_id: id() } } });
  const refused = (code, error_description, status = 400) => ({ status, json: { code, error: 'invalid_grant', error_description } });
  const ok = (data) => ({ json: { code: 0, msg: 'success', data } });
  function issue(scope) {
    const token = id('feishu-access-', 24);
    const again = id('feishu-refresh-', 24);
    access.set(token, { until: Date.now() + 7200_000, scope });
    refresh.set(again, { used: false, scope });
    return { json: { code: 0, access_token: token, expires_in: 7200, token_type: 'Bearer', scope, ...(scope.split(' ').includes('offline_access') ? { refresh_token: again, refresh_token_expires_in: 604800 } : {}) } };
  }

  const fake = await serve((request) => {
    const path = request.path.replace(/^\/open-apis\//, '');
    if (path === 'authen/v1/authorize') {
      const { client_id, response_type, redirect_uri, scope, code_challenge, code_challenge_method } = request.query;
      if (client_id !== appId) return { status: 400, text: 'error 20048: no such app' };
      if (response_type !== 'code' || !code_challenge || code_challenge_method !== 'S256') return { status: 400, text: 'error 20001: response_type or code_challenge' };
      if (!redirect_uri || !(state.redirects ? state.redirects.includes(redirect_uri) : /^http:\/\/localhost:\d+\//.test(redirect_uri))) return { status: 400, text: 'error 20029: redirect_uri is not registered' };
      return grants.grant(request.query, state.refuse, scope ?? '');
    }
    if (path === 'authen/v2/oauth/token') {
      const body = request.json ?? {};
      if (body.client_id !== appId || body.client_secret !== appSecret) return refused(20002, 'The client secret is invalid.');
      if (body.grant_type === 'authorization_code') {
        const asked = grants.take(body);
        if (asked === 'missing') return refused(20003, 'The authorization code is not found.');
        if (asked === 'used') return refused(20065, 'The authorization code has been used.');
        if (asked === 'redirect') return refused(20071, 'The redirect_uri does not match.');
        if (asked === 'verifier') return refused(20049, 'The code_challenge check failed.');
        return issue(asked.scope);
      }
      if (body.grant_type === 'refresh_token') {
        const kept = refresh.get(body.refresh_token);
        if (!kept) return refused(20026, 'The refresh token is invalid.');
        if (kept.used) return refused(20073, 'The refresh token has been used.');
        kept.used = true;
        return issue(kept.scope);
      }
      return refused(20036, 'The grant_type is not supported.');
    }
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    const signed = token ? access.get(token) : undefined;
    if (!signed) return no(99991668, 'Invalid access token for authorization. Please make a request with token attached.');
    if (signed.until <= Date.now()) return no(99991677, 'token expire');
    const may = (scope) => (signed.scope.split(' ').includes(scope) ? null : no(99991679, `Unauthorized. You do not have permission to perform the requested operation on the resource. required one of these privileges: [${scope}]. https://open.feishu.cn/app/${appId}/auth?q=${scope}&op_from=openapi`));
    if (path === 'authen/v1/user_info') return ok({ name: state.name, open_id: 'ou_1' });
    if (path === 'drive/v1/medias/upload_all') {
      const refusal = may('docs:document.media:upload');
      if (refusal) return refusal;
      const value = (name) => request.form?.find((item) => item.name === name)?.value;
      const file = request.form?.find((item) => item.name === 'file')?.bytes;
      let extra = {};
      try {
        extra = JSON.parse(value('extra') ?? '');
      } catch {}
      if (!file || value('parent_type') !== 'ccm_import_open' || extra.obj_type !== 'docx' || extra.file_extension !== 'docx') return no(1061002, 'params error.');
      if (!value('file_name') || characters(value('file_name')) > 250) return no(1061008, 'file name is empty or too long.');
      if (file.length > 20 * 1024 * 1024) return no(1061043, 'file size beyond limit.');
      if (Number(value('size')) !== file.length) return no(1062009, 'actual size does not match size.');
      const fileToken = id('box', 12);
      files.set(fileToken, { name: value('file_name'), bytes: file });
      return ok({ file_token: fileToken });
    }
    const refusal = path.startsWith('drive/v1/import_tasks') ? may('docs:document:import') : null;
    if (refusal) return refusal;
    if (path === 'drive/v1/import_tasks' && request.method === 'POST') {
      const { file_extension, file_token, type, file_name, point } = request.json ?? {};
      const file = files.get(file_token);
      if (!file) return no(1069907, 'file token not exist', 404);
      if (file_extension !== 'docx' || type !== 'docx') return no(1069910, 'file extension not match');
      if (kindOf(file.bytes) !== 'zip') return no(1069911, 'file type not match');
      if (point?.mount_type !== 1 || !folders.has(point?.mount_key)) return no(1069908, 'mount point not exist or no permission', 403);
      const ticket = id('', 10);
      tickets.set(ticket, { polls: state.polls, name: file_name, folder: point.mount_key, bytes: file.bytes });
      return ok({ ticket });
    }
    const ticket = /^drive\/v1\/import_tasks\/([^/]+)$/.exec(path)?.[1];
    if (ticket && request.method === 'GET') {
      const task = tickets.get(ticket);
      if (!task) return no(1069904, 'invalid param');
      if (task.polls-- > 0) return ok({ result: { ticket, type: 'docx', job_status: task.polls > 0 ? 1 : 2, job_error_msg: '' } });
      if (state.jobStatus !== 0) return ok({ result: { ticket, type: 'docx', job_status: state.jobStatus, job_error_msg: state.jobError } });
      if (!task.doc) {
        task.doc = id('dox', 12);
        docs.set(task.doc, { name: task.name, folder: task.folder, bytes: task.bytes });
      }
      return ok({ result: { ticket, type: 'docx', job_status: 0, job_error_msg: 'success', token: task.doc, url: `https://example.feishu.cn/docx/${task.doc}`, extra: state.extra } });
    }
    return { status: 404, text: '404 page not found' };
  });

  return Object.assign(fake, {
    appId,
    appSecret,
    docs,
    files,
    folders,
    state,
    tokens: () => [...access.keys(), ...refresh.keys()],
    /** Every access token is over: 99991677. */
    expireTokens() {
      for (const signed of access.values()) signed.until = 0;
    },
    /** The person took the app's permission away: neither kind of token works. */
    revokeAll() {
      access.clear();
      refresh.clear();
    },
  });
}

// ---- Google ---------------------------------------------------------------------------------------------------------

const DRIVE_FILE = 'https://www.googleapis.com/auth/drive.file';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/**
 * Google's sign-in and the parts of the Drive API that make a doc out of a Word file.
 * @param {import('./fake-send-services.d.mts').FakeGoogleOptions} [options]
 * @returns {Promise<import('./fake-send-services.d.mts').FakeGoogle>}
 */
export async function startFakeGoogle(options = {}) {
  const clientId = options.clientId ?? '1234567890-fake.apps.googleusercontent.com';
  const clientSecret = options.clientSecret ?? id('google-secret-', 12);
  const state = { refuse: false, scope: null, email: options.email ?? 'someone@example.com', apiOn: options.apiOn ?? true, settle: options.settle ?? 0, wrongSession: false };
  const grants = codes();
  const access = new Map();
  const refresh = new Set();
  const files = new Map();
  const sessions = new Map();
  let clock = Date.parse('2026-01-01T00:00:00.000Z');
  /** A time that never comes twice. */
  const now = () => new Date((clock += 1000)).toISOString();
  const no = (status, reason, message) => ({ status, json: { error: { code: status, message, errors: [{ message, domain: 'global', reason }] } } });
  const refused = (error, error_description, status = 400) => ({ status, json: { error, error_description } });

  const view = (fileId, file) => ({ id: fileId, name: file.name, version: String(file.version), modifiedTime: file.modifiedTime, trashed: file.trashed, webViewLink: `https://docs.google.com/document/d/${fileId}/edit?usp=drivesdk` });
  /** What an ended upload makes of the file, once. */
  function finish(session) {
    if (!session.done) {
      const fileId = session.fileId ?? id('gdoc', 12);
      const before = files.get(fileId);
      files.set(fileId, { name: session.metadata.name, bytes: session.received, version: (before?.version ?? 0) + 3, modifiedTime: now(), trashed: false, settle: state.settle });
      session.done = fileId;
    }
    return { json: view(session.done, files.get(session.done)) };
  }

  const fake = await serve((request) => {
    const { path } = request;
    if (path === '/o/oauth2/v2/auth') {
      const { client_id, response_type, redirect_uri, scope, code_challenge, code_challenge_method } = request.query;
      if (client_id !== clientId) return { status: 401, text: 'Error 401: invalid_client' };
      if (response_type !== 'code' || !scope || !code_challenge || code_challenge_method !== 'S256') return { status: 400, text: 'Error 400: invalid_request' };
      if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(redirect_uri ?? '')) return { status: 400, text: 'Error 400: redirect_uri_mismatch' };
      return grants.grant(request.query, state.refuse, state.scope ?? scope);
    }
    if (path === '/token') {
      const body = request.fields ?? {};
      if (body.client_id !== clientId || body.client_secret !== clientSecret) return refused('invalid_client', 'The provided client secret is invalid.', 401);
      const issue = (scope, again) => {
        const token = id('google-access-', 24);
        access.set(token, { until: Date.now() + 3599_000, scope });
        return { json: { access_token: token, expires_in: 3599, scope, token_type: 'Bearer', ...(again ? { refresh_token: again } : {}) } };
      };
      if (body.grant_type === 'authorization_code') {
        const asked = grants.take(body);
        if (typeof asked === 'string') return refused(asked === 'redirect' ? 'redirect_uri_mismatch' : 'invalid_grant', asked === 'verifier' ? 'Invalid code verifier.' : 'Malformed auth code.');
        const again = asked.access_type === 'offline' ? id('google-refresh-', 24) : undefined;
        if (again) refresh.add(again);
        return issue(asked.scope, again);
      }
      if (body.grant_type === 'refresh_token') return refresh.has(body.refresh_token) ? issue(DRIVE_FILE) : refused('invalid_grant', 'Token has been expired or revoked.');
      return refused('unsupported_grant_type', 'Invalid grant_type');
    }
    if (path === '/revoke') {
      const token = request.fields?.token ?? request.query.token;
      if (!refresh.delete(token) && !access.delete(token)) return refused('invalid_token', 'Token expired or revoked');
      access.clear();
      return { json: {} };
    }
    // An upload session's address is itself the permission to write to it.
    if (request.method === 'PUT' && path.startsWith('/upload/drive/v3/files')) {
      const session = sessions.get(request.query.upload_id);
      if (!session) return no(404, 'notFound', 'Upload session not found.');
      if (session.done) return finish(session);
      const range = /^bytes (?:(\d+)-(\d+)|\*)\/(\d+)$/.exec(request.headers['content-range'] ?? '');
      if (range && Number(range[3]) !== session.total) return no(400, 'badRequest', 'The size is not the one declared.');
      if (!range || range[1] !== undefined) {
        const from = range ? Number(range[1]) : 0;
        if (from > session.received.length) return no(400, 'badRequest', 'A part is missing.');
        session.received = Buffer.concat([session.received.subarray(0, from), request.bytes]);
      }
      if (session.received.length === session.total) return kindOf(session.received) === 'zip' ? finish(session) : no(400, 'badRequest', 'Bad Request');
      return { status: 308, headers: session.received.length ? { range: `bytes=0-${session.received.length - 1}` } : {} };
    }
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    const signed = token ? access.get(token) : undefined;
    if (!signed || signed.until <= Date.now()) return no(401, 'authError', 'Invalid Credentials');
    if (!state.apiOn) {
      const message = 'Google Drive API has not been used in project 1234567890 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=1234567890 then retry.';
      return { status: 403, json: { error: { code: 403, message, errors: [{ message, domain: 'usageLimits', reason: 'accessNotConfigured' }], status: 'PERMISSION_DENIED', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED', domain: 'googleapis.com' }] } } };
    }
    if (!signed.scope.split(' ').includes(DRIVE_FILE)) return no(403, 'insufficientPermissions', 'Insufficient Permission: Request had insufficient authentication scopes.');
    if (path === '/drive/v3/about') return request.query.fields ? { json: { user: { emailAddress: state.email, displayName: 'Someone' } } } : no(400, 'required', "The 'fields' parameter is required for this method.");
    const known = /^(\/upload)?\/drive\/v3\/files(?:\/([^/]+))?$/.exec(path);
    if (!known) return { status: 404, text: 'Not Found' };
    const [, upload, fileId] = known;
    const file = fileId ? files.get(fileId) : undefined;
    if (fileId && !file) return no(404, 'notFound', `File not found: ${fileId}.`);
    if (upload) {
      if (request.query.uploadType !== 'resumable' || request.method !== (fileId ? 'PATCH' : 'POST')) return no(400, 'badRequest', 'Bad Request');
      if (request.headers['x-upload-content-type'] !== DOCX || request.json?.mimeType !== 'application/vnd.google-apps.document') return no(400, 'badRequest', 'Bad Request');
      const uploadId = id('upload-', 20);
      sessions.set(uploadId, { fileId, metadata: request.json, total: Number(request.headers['x-upload-content-length']), received: Buffer.alloc(0), done: null });
      const at = state.wrongSession ? 'http://127.0.0.1:9' : fake.origin;
      return { status: 200, headers: { location: `${at}${path}?uploadType=resumable&upload_id=${uploadId}` } };
    }
    if (request.method !== 'GET' || !file) return no(400, 'badRequest', 'Bad Request');
    // Google is still at work on it: its time moves on once more for each look.
    if (file.settle > 0) {
      file.settle--;
      file.modifiedTime = now();
    }
    return { json: view(fileId, file) };
  });

  return Object.assign(fake, {
    clientId,
    clientSecret,
    files,
    sessions,
    state,
    tokens: () => [...access.keys(), ...refresh, ...sessions.keys()],
    /** Every access token is over: 401. */
    expireTokens() {
      for (const signed of access.values()) signed.until = 0;
    },
    revokeAll() {
      access.clear();
      refresh.clear();
    },
    /** Someone edits a doc in the browser. */
    changeDoc(fileId) {
      const file = files.get(fileId);
      file.version++;
      file.modifiedTime = now();
    },
    /** Something at Google touches a doc that no person changed: only its `version` moves. */
    touchDoc(fileId) {
      files.get(fileId).version++;
    },
    trash(fileId) {
      files.get(fileId).trashed = true;
    },
    remove: (fileId) => files.delete(fileId),
    /** The next upload breaks off after `bytes` bytes, which its session keeps. */
    cutUpload(bytes) {
      fake.drop(/^\/upload\//, { method: 'PUT', made: (request) => void (sessions.get(request.query.upload_id).received = request.bytes.subarray(0, bytes)) });
    },
  });
}

// ---- a site that speaks Micropub -------------------------------------------------------------------------------------

/** The end of an address made from a text, as sites make one. */
const slugFrom = (text) => String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
const listed = (value) => (Array.isArray(value) ? value : value === undefined ? [] : [value]);

/** How each kind of server answers, as the source and the documents of those that exist say. */
const MICROPUB_MODES = {
  // Only what the specification demands: a post and its address. No file, no way to read a post back or to change one.
  plain: { created: 201, media: 'none', source: false, update: false, refusedToken: [403, 'forbidden'], scope: [401, 'insufficient_scope'], openConfig: true },
  // Says nothing of drafts although it keeps them; a draft's address is `?p=12` until someone publishes it.
  wordpress: { created: 201, media: 'same', source: true, update: true, refusedToken: [401, 'unauthorized'], scope: [403, 'insufficient_scope'], remakesSlug: true },
  // Writes files into a repository and builds later: `202` for all, and a changed address is an answer of its own.
  static: { created: 202, media: 'same', source: true, update: true, refusedToken: [401, 'unauthorized'], scope: [403, 'insufficient_scope'], remakesSlug: true, videos: false },
  // Everything docs/integrating/blog-endpoint.md describes.
  full: { created: 201, media: 'same', source: true, update: true, refusedToken: [403, 'forbidden'], scope: [401, 'insufficient_scope'], idempotency: true, preview: true },
};

/**
 * A site with a Micropub endpoint at `/micropub` and one for files at `/media`. It shows its published posts and all its
 * files to anyone, as a real one does, and a draft to nobody.
 * @returns {Promise<import('./fake-send-services.d.mts').FakeMicropub>}
 */
export async function startFakeMicropub({ mode = 'full', token = id('blog-token-', 16), media, describe } = {}) {
  const how = MICROPUB_MODES[mode];
  const state = { token, scope: true, config: undefined, location: true, relative: false, source: how.source, update: how.update, videos: how.videos ?? true, maxBytes: 20 * 1024 * 1024 };
  /** Posts by their number, and files by the end of their address. */
  const posts = new Map();
  const files = new Map();
  /** What an `Idempotency-Key` made. */
  const keys = new Map();
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const now = () => new Date((clock += 1000)).toISOString();
  const no = ([status, error], description) => ({ status, json: { error, error_description: description } });
  const invalid = (description) => no([400, 'invalid_request'], description);

  const pathOf = (post) => (mode === 'wordpress' ? (post.draft ? `/?p=${post.number}` : `/2026/01/${encodeURIComponent(post.slug)}/`) : `/posts/${encodeURIComponent(post.slug)}`);
  const addressOf = (post) => `${fake.origin}${pathOf(post)}`;
  const postAt = (address) => {
    if (!URL.canParse(address, fake.origin)) return undefined;
    const url = new URL(address, fake.origin);
    // The number goes on leading to a post after it is published.
    const number = mode === 'wordpress' && url.pathname === '/' ? Number(url.searchParams.get('p')) : 0;
    return [...posts.values()].find((post) => post.number === number || pathOf(post) === url.pathname);
  };
  const freeSlug = (wanted, mine) => {
    const name = slugFrom(wanted) || `post-${posts.size + 1}`;
    for (let n = 1; ; n++) {
      const slug = n === 1 ? name : `${name}-${n}`;
      if (![...posts.values()].some((post) => post !== mine && post.slug === slug)) return slug;
    }
  };

  function configAnswer() {
    const mediaEndpoint = (media ?? how.media) === 'none' ? {} : { 'media-endpoint': `${(elsewhere ?? fake).origin}/media` };
    const own = {
      plain: {},
      wordpress: { 'syndicate-to': [], 'post-types': [{ type: 'article', name: 'Article' }, { type: 'note', name: 'Note' }], q: ['config', 'source', 'category'] },
      static: { 'post-types': [{ type: 'article', name: 'Article', properties: ['name', 'summary', 'category', 'content', 'featured', 'post-status'] }, { type: 'note', name: 'Note' }], categories: ['news'] },
      full: {
        'open-artifacts': {
          v: 1,
          label: 'My blog',
          body: 'markdown',
          pictures: { types: ['image/png', 'image/jpeg', 'image/webp'], maxBytes: 5 * 1024 * 1024, maxWidth: 2400 },
          videos: { types: ['video/mp4'], maxBytes: 20 * 1024 * 1024 },
          titleMax: 120,
          properties: ['summary', 'category', 'featured', 'mp-slug', 'post-status'],
          update: 'replace',
          idempotency: true,
          fields: [{ name: 'series', label: 'Series', type: 'choice', choices: [{ id: 'notes', label: 'Notes' }, { id: 'guides', label: 'Guides' }] }],
          ...describe,
        },
      },
    }[mode];
    return { ...mediaEndpoint, ...own, ...state.config };
  }

  function sourceAnswer(address) {
    if (!state.source) return invalid('q: only config is answered.');
    const post = postAt(address);
    if (!post) return invalid(`not found: ${address}`);
    // This one goes on answering what was last sent to it, whatever was written in its editor since.
    const content = mode === 'wordpress' && post.sent ? post.sent : post.properties.content;
    return { json: { type: ['h-entry'], properties: { ...post.properties, content, 'post-status': [post.draft ? 'draft' : 'published'], url: [addressOf(post)], published: [post.made], updated: [post.updated] } } };
  }

  /** What a post keeps of the properties it was sent: the commands to the server are not among them. */
  const kept = (properties) => Object.fromEntries(Object.entries(properties).filter(([name]) => !name.startsWith('mp-') && name !== 'post-status'));
  const located = (status, post, more = {}) => ({ status, ...(more.json ? { json: more.json } : {}), headers: state.location ? { location: state.relative ? pathOf(post) : addressOf(post) } : {} });

  function create(request) {
    const { type, properties } = request.json;
    if (!listed(type).includes('h-entry') || typeof properties !== 'object' || Object.values(properties).some((value) => !Array.isArray(value))) return invalid('type: h-entry, and properties whose values are lists.');
    if (!properties.name?.[0] && !properties.content?.[0]) return invalid('name or content is missing.');
    const key = request.headers['idempotency-key'];
    const before = how.idempotency && key ? posts.get(keys.get(key)) : undefined;
    const number = posts.size ? Math.max(...posts.keys()) + 1 : 12;
    const made = now();
    const post = before ?? {
      number,
      slug: freeSlug(properties['mp-slug']?.[0] ?? properties.name?.[0] ?? ''),
      draft: mode !== 'plain' && properties['post-status']?.[0] === 'draft',
      destination: properties['mp-destination']?.[0],
      properties: kept(properties),
      made,
      updated: made,
      preview: id('', 8),
    };
    posts.set(post.number, post);
    if (key) keys.set(key, post.number);
    if (mode === 'static') return located(how.created, post, { json: { success: 'create_pending', success_description: `Post will be created at ${addressOf(post)}` } });
    return located(how.created, post, how.preview && post.draft ? { json: { url: addressOf(post), preview: `${addressOf(post)}?preview=${post.preview}` } } : {});
  }

  function update(request) {
    if (!state.update) return invalid('action: posts cannot be changed here.');
    const { url, replace = {}, delete: gone = [] } = request.json;
    const post = postAt(url);
    if (!post) return invalid(`${url} not found`);
    if ([replace, gone].every((part) => !Object.keys(part).length)) return invalid('replace, add or delete is missing.');
    if (Object.values(replace).some((value) => !Array.isArray(value))) return invalid('replace: lists only.');
    const address = addressOf(post);
    Object.assign(post.properties, kept(replace));
    for (const name of listed(gone)) delete post.properties[name];
    if (replace.content) post.sent = replace.content;
    if (replace['mp-slug']) post.slug = freeSlug(replace['mp-slug'][0], post);
    else if (replace.name && how.remakesSlug) post.slug = freeSlug(replace.name[0], post);
    post.updated = now();
    if (mode === 'wordpress') return { status: 200 };
    if (mode === 'static') return addressOf(post) === address ? located(200, post, { json: { success: 'update' } }) : located(201, post, { json: { success: 'update_moved' } });
    return { json: { url: addressOf(post) } };
  }

  function upload(request) {
    const file = request.form?.find((part) => part.name === 'file' && part.bytes);
    if (!file) return invalid('Send multipart/form-data with a part named file.');
    const kind = kindOf(file.bytes);
    if (kind === 'unknown' || kind === 'zip') return invalid('This type of file is not taken.');
    if ((kind === 'mp4' || kind === 'webm') && !state.videos) return no([501, 'not_implemented'], 'No configuration provided for video post type');
    if (file.bytes.length > state.maxBytes) return no([413, 'invalid_request'], `At most ${state.maxBytes} bytes.`);
    const name = `${id('', 6)}-${file.filename}`;
    files.set(name, { name: file.filename, type: file.type, bytes: file.bytes });
    const base = (elsewhere ?? fake).origin;
    return { status: how.created, headers: state.location ? { location: state.relative ? `/files/${name}` : `${base}/files/${name}` } : {} };
  }

  function answer(request) {
    const { method, path, query } = request;
    if (path === '/micropub' || path === '/media') {
      const given = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1];
      const open = how.openConfig && method === 'GET' && query.q === 'config';
      if (!open && !given) return no([401, 'unauthorized'], 'A token is needed.');
      if (!open && given !== state.token) return no(how.refusedToken, 'The access token is not known.');
      if (path === '/media') return method === 'POST' ? (state.scope ? upload(request) : no(how.scope, 'insufficient to upload media')) : invalid('POST only.');
      if (method === 'GET') return query.q === 'config' ? { json: configAnswer() } : query.q === 'source' ? sourceAnswer(query.url) : invalid('q is not known.');
      if (!state.scope) return no(how.scope, 'insufficient to create posts');
      if (!request.json) return invalid('JSON only.');
      return request.json.action === undefined ? create(request) : request.json.action === 'update' ? update(request) : invalid('action is not known.');
    }
    const file = path.startsWith('/files/') ? files.get(decodeURIComponent(path.slice('/files/'.length))) : undefined;
    if (file) return { bytes: file.bytes, headers: { 'content-type': file.type } };
    const post = postAt(`${path}?${new URLSearchParams(query)}`);
    if (!post || (post.draft && query.preview !== post.preview)) return { status: 404, text: '<h1>Not found</h1>', headers: { 'content-type': 'text/html' } };
    return { text: `<!doctype html><title>${post.properties.name?.[0] ?? ''}</title>${post.properties.content?.[0]?.html ?? post.properties.content?.[0] ?? ''}`, headers: { 'content-type': 'text/html; charset=utf-8' } };
  }

  const fake = await serve(answer);
  const elsewhere = media === 'other' ? await serve(answer) : undefined;
  const must = (address) => {
    const post = postAt(address);
    if (!post) throw new Error(`no post at ${address}`);
    return post;
  };
  const tokens = [token];
  return Object.assign(fake, {
    mode,
    token,
    endpoint: `${fake.origin}/micropub`,
    posts,
    files,
    state,
    /** The server its files go to: itself, unless `media` is 'other'. */
    media: elsewhere ?? fake,
    postAt,
    addressOf,
    /** A person writes in the site's editor. */
    changePost(address, properties) {
      const post = must(address);
      Object.assign(post.properties, properties);
      post.updated = now();
    },
    /** A person publishes a draft: its text stays, its address may not. */
    publishPost(address) {
      const post = must(address);
      post.draft = false;
      post.updated = now();
      return addressOf(post);
    },
    removePost: (address) => posts.delete(must(address).number),
    tokens: () => [...tokens],
    expireTokens() {
      state.token = id('blog-token-', 16);
      tokens.push(state.token);
    },
    close: ((close) => async () => void (await Promise.all([close(), elsewhere?.close()])))(fake.close.bind(fake)),
  });
}

/**
 * All of them, and the environment that points a daemon at Feishu and Google (WeChat's address is its target's `apiBase`
 * setting, the site's its `endpoint`).
 * @returns {Promise<import('./fake-send-services.d.mts').FakeSendServices>}
 */
export async function startFakeSendServices(options = {}) {
  const [wechat, feishu, google, micropub] = await Promise.all([startFakeWechat(options.wechat), startFakeFeishu(options.feishu), startFakeGoogle(options.google), startFakeMicropub(options.micropub)]);
  return {
    wechat,
    feishu,
    google,
    micropub,
    env: { OPEN_ARTIFACTS_SEND_FEISHU_URL: feishu.origin, OPEN_ARTIFACTS_SEND_GOOGLE_URL: google.origin },
    async close() {
      await Promise.all([wechat.close(), feishu.close(), google.close(), micropub.close()]);
    },
  };
}
