/**
 * A post on a blog or a website that speaks Micropub (micropub-site.ts): made as a draft unless the person chose to
 * publish it, or put in place of the one an earlier send made.
 *
 * The files go up first, one at a time (a static site often writes each into a commit of its own, and those collide),
 * so nothing is made when a picture fails. What went up is written down at once: a send after one that failed uses it
 * again where the site still shows it. A new post goes out once: a site that honours `Idempotency-Key` is asked
 * again when its answer was lost, any other may have made it.
 *
 * An update never touches whether a post is published. Before it the post is read back (`q=source`) and compared with
 * how it was after the last send, so that a change made on the site is not lost without a word; and only what differs
 * from the last send goes along with the text, since many a site works out a post's address anew from a title.
 */

import { randomUUID } from 'node:crypto';
import { ARTICLE_PICTURE_SCHEME, ARTICLE_VIDEO_SCHEME, sendFieldsProblem, type SendNote } from '@openartifactsai/protocol';
import { SendFailure, type SendContext, type SendDescription, type SendJob, type SendOutcome, type SendProvider } from '../provider.ts';
import { pause, UPLOAD_MS, type Answer } from './http.ts';
import { examineSite } from './micropub-check.ts';
import { changeBetween, DESTINATION, endpointOf, honours, isOurField, micropubInfo, Site, siteDescription, siteName, slugIn, type MicropubTiming, type SiteConfig } from './micropub-site.ts';

const TIMING: MicropubTiming = { sourceTries: 3, sourceWaitMs: 2_000, againMs: 1_000 };

const text = (value: string | boolean | undefined): string => (typeof value === 'string' ? value.trim() : '');
/** Tags as a person separates them, in Chinese too. */
const tagsOf = (value: string | boolean | undefined): string[] => [...new Set(text(value).split(/[,，、]/).map((tag) => tag.trim()).filter(Boolean))];
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const attribute = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** An address between the parentheses of a Markdown link. */
const inMarkdown = (address: string): string => address.replace(/[()<>\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);

/** Where `remote.keep` has the key of a form's picture: no key of a file looks like it. */
const keptField = (name: string): string => `field:${name}`;

const willDraft = (job: SendJob, drafts: SendDescription['drafts']): boolean => !job.previous && job.fields.publish !== true && drafts !== 'no';

function check(job: SendJob, description?: SendDescription): void {
  if (!job.article) throw new SendFailure('unsupported', 'A blog or website takes an article.');
  if (!job.title.trim()) throw new SendFailure('missing_field', 'Give it a title.', { data: { field: 'title' } });
  if (!job.previous && description?.drafts === 'no' && job.fields.publish !== true) {
    throw new SendFailure('invalid_request', 'This site keeps no drafts: a post is public as soon as it is sent.', { fix: 'Turn on “Publish at once” to send it.', data: { field: 'publish' } });
  }
  if (job.previous && description?.update === 'none') {
    throw new SendFailure('unsupported', 'This site cannot change a post that is there.', { fix: 'Send it as a new one.' });
  }
  // The form was checked against what the site said a while ago: the site refuses a post by what it says now.
  const own = (description?.fields ?? []).filter((field) => !isOurField(field.name) && field.type !== 'picture' && !(field.newOnly && job.previous));
  const problem = sendFieldsProblem({ fields: own, ...(description?.titleMax ? { titleMax: description.titleMax } : {}) }, job.title, Object.fromEntries(own.map(({ name }) => [name, job.fields[name]])));
  if (problem) throw new SendFailure(problem.code, problem.message, { ...(problem.fix ? { fix: problem.fix } : {}), ...(problem.data ? { data: problem.data } : {}) });
}

// ---- the files ------------------------------------------------------------------------------------------------------

interface Upload {
  key: string;
  path: string;
  mime: string;
  /** What the file is called there. */
  name: string;
  /** The field an error names: `pictures`, `videos`, or a picture field. */
  field: string;
}

/** How many files are looked for at the site at once. */
const LOOKS = 6;

/** The keys that are no fingerprint: a file without one has its name for a key, which is another file's next time. */
const namesOf = ({ pictures, videos = [] }: NonNullable<SendJob['article']>): Set<string> => new Set([...pictures, ...videos].filter((file) => file.key === file.name).map((file) => file.key));

/** The address of each of `files` that an earlier send put there without ending well, where the site still shows it. */
async function leftThere(files: Upload[], site: Site, media: URL, ctx: SendContext): Promise<Map<string, string>> {
  const addresses = new Map<string, string>();
  const left = files.flatMap((file) => {
    const address = site.webAddress(ctx.left?.get(file.key));
    return address ? [{ file, address }] : [];
  });
  let next = 0;
  const looker = async (): Promise<void> => {
    while (next < left.length) {
      const { file, address } = left[next++]!;
      if (await site.serves(address, file.mime, media)) addresses.set(file.key, address);
    }
  };
  await Promise.all(Array.from({ length: Math.min(LOOKS, left.length) }, looker));
  if (left.length) ctx.log(`${addresses.size} of ${left.length} files are there from a send that did not end well`);
  return addresses;
}

/** What a file is called at the site: the same for the same file and never another post's, as some sites keep the name. */
const fileName = (kind: string, key: string): string => `${kind}-${key.replace(/[^A-Za-z0-9]+/g, '').slice(0, 16) || 'file'}`;

/** Every file of a job, each once: the text's pictures, then the form's, then the videos. */
function filesOf(job: SendJob): Upload[] {
  const { pictures, videos = [] } = job.article!;
  const all: Upload[] = [
    ...pictures.map((picture) => ({ key: picture.key, path: picture.path, mime: picture.mime, name: fileName('picture', picture.key), field: 'pictures' })),
    ...Object.entries(job.pictures).map(([field, picture]) => ({ key: picture.key, path: picture.path, mime: picture.mime, name: fileName(field === 'cover' ? 'cover' : 'picture', picture.key), field })),
    ...videos.map((video) => ({ key: video.key, path: video.path, mime: video.mime, name: fileName('video', video.key), field: 'videos' })),
  ];
  const distinct = new Map<string, Upload>();
  for (const file of all) if (!distinct.has(file.key)) distinct.set(file.key, file);
  return [...distinct.values()];
}

/**
 * The address of each file by its key: those the last send kept, those a failed one left, and the ones uploaded now. A
 * video the site refuses has none. `names`: the keys that are no fingerprint.
 */
async function uploadFiles(files: Upload[], names: ReadonlySet<string>, site: Site, config: SiteConfig, kept: Record<string, string>, ctx: SendContext): Promise<Map<string, string>> {
  const addresses = new Map<string, string>();
  let missing: Upload[] = [];
  for (const file of files) {
    const address = site.webAddress(kept[file.key]);
    if (address) addresses.set(file.key, address);
    else missing.push(file);
  }
  const { media } = config;
  if (!media) {
    const picture = missing.find((file) => file.field !== 'videos');
    if (picture) throw new SendFailure('unsupported', `${site.host} takes no files, so ${picture.field === 'cover' ? 'the cover' : 'its pictures'} cannot go along.`, { fix: `Send it without ${picture.field === 'cover' ? 'the cover' : 'pictures'}, or give the site a media endpoint.`, data: { field: picture.field } });
    return addresses;
  }
  for (const [key, address] of await leftThere(missing.filter((file) => !names.has(file.key)), site, media, ctx)) addresses.set(key, address);
  missing = missing.filter((file) => !addresses.has(file.key));
  if (!missing.length) return addresses;
  site.allowFiles(media);
  ctx.progress('pictures', 0, missing.length);
  for (const [i, file] of missing.entries()) {
    const outcome = await site.upload(media, file, file.name, file.field);
    if ('address' in outcome) {
      addresses.set(file.key, outcome.address);
      if (!names.has(file.key)) ctx.left?.put(file.key, outcome.address);
    } else if (file.field !== 'videos') throw outcome.refused;
    else ctx.log(`a video was refused: ${outcome.refused.message}`);
    ctx.progress('pictures', i + 1, missing.length);
  }
  return addresses;
}

/** Both texts with the address of each file. A video without one leaves its name; a picture without one leaves nothing. */
function filledText(article: NonNullable<SendJob['article']>, addresses: Map<string, string>): { html: string; markdown?: string; videos: number; pictures: number } {
  const byName = new Map([...article.pictures, ...(article.videos ?? [])].map((file) => [file.name, addresses.get(file.key)]));
  const lost = new Set<string>();
  const videoTag = `<video src="${ARTICLE_VIDEO_SCHEME}(v\\d+)"[^>]*><a href="${ARTICLE_VIDEO_SCHEME}\\1">([\\s\\S]*?)</a></video>`;
  const html = article.html
    // Alone in its figure, its name becomes a paragraph; beside other words or over a caption it is one more of them.
    .replace(new RegExp(`<figure>${videoTag}</figure>`, 'g'), (whole, name: string, title: string) => (byName.get(name) ? whole : (lost.add(name), `<p>${title}</p>`)))
    .replace(new RegExp(videoTag, 'g'), (whole, name: string, title: string) => {
      const address = byName.get(name);
      if (address) return whole.split(`"${ARTICLE_VIDEO_SCHEME}${name}"`).join(`"${attribute(address)}"`);
      lost.add(name);
      return title;
    })
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const name = new RegExp(`${ARTICLE_PICTURE_SCHEME}([A-Za-z0-9_-]+)`).exec(tag)?.[1];
      if (!name) return tag;
      const address = byName.get(name);
      if (address) return tag.split(`${ARTICLE_PICTURE_SCHEME}${name}`).join(attribute(address));
      lost.add(name);
      return '';
    });
  const markdown = article.markdown
    ?.replace(new RegExp(`\\[((?:\\\\.|[^\\]\\\\])*)\\]\\(${ARTICLE_VIDEO_SCHEME}(v\\d+)\\)`, 'g'), (_, title: string, name: string) => {
      const address = byName.get(name);
      return address ? `[${title}](${inMarkdown(address)})` : title;
    })
    .replace(new RegExp(`!\\[((?:\\\\.|[^\\]\\\\])*)\\]\\(${ARTICLE_PICTURE_SCHEME}(p\\d+)([^)]*)\\)`, 'g'), (_, alt: string, name: string, rest: string) => {
      const address = byName.get(name);
      return address ? `![${alt}](${inMarkdown(address)}${rest})` : '';
    });
  const videos = [...lost].filter((name) => name.startsWith('v')).length;
  return { html, ...(markdown === undefined ? {} : { markdown }), videos, pictures: lost.size - videos };
}

// ---- what a post says -----------------------------------------------------------------------------------------------

type Properties = Record<string, unknown[]>;

/** A form's texts and switches as properties, with the field each came from; `null` for one that is empty. */
function textProperties(job: SendJob): { property: string; field: string; values: unknown[] | null }[] {
  const ours: Record<string, string> = { digest: 'summary', tags: 'category', slug: 'mp-slug' };
  return Object.entries(job.fields).flatMap(([field, value]) => {
    // The status and the destination are a new post's alone. A field of the site's own is a property by its name.
    if (isOurField(field) && !ours[field]) return [];
    const values = field === 'tags' ? tagsOf(value) : typeof value === 'boolean' ? [value] : text(value) ? [text(value)] : [];
    return [{ property: ours[field] ?? field, field, values: values.length ? values : null }];
  });
}

/** The property a picture field fills in. */
const pictureProperty = (field: string): string => (field === 'cover' ? 'featured' : field);

const contentOf = ({ html, markdown }: { html: string; markdown?: string }): unknown[] => [{ html, ...(markdown === undefined ? {} : { value: markdown }) }];

/** What a new post is made of. Never `photo` or `video`: a site would take the article for a post of another kind. */
function newPost(job: SendJob, config: SiteConfig, content: unknown[], addresses: Map<string, string>): Properties {
  const { publish } = job.fields;
  const properties: Properties = { name: [job.title], content };
  for (const { property, values } of textProperties(job)) if (values) properties[property] = values;
  for (const [field, picture] of Object.entries(job.pictures)) properties[pictureProperty(field)] = [addresses.get(picture.key)];
  const destination = text(job.fields[DESTINATION]);
  if (destination) properties['mp-destination'] = [destination];
  if (config.drafts !== 'no') properties['post-status'] = [publish === true ? 'published' : 'draft'];
  return properties;
}

/** What differs from the last send: what stands in place of what was there, and what goes. `address`: where the post is now. */
function changesOf(job: SendJob, config: SiteConfig, content: unknown[], addresses: Map<string, string>, address: string): { replace: Properties; gone: string[] } {
  const previous = job.previous!;
  const last = job.last ?? { title: '', fields: {} };
  const replace: Properties = { content };
  const gone: string[] = [];
  // Over something changed there the whole text goes, not only what differs from the last send.
  const retitled = job.force || job.title !== last.title;
  if (retitled) replace.name = [job.title];
  const were = new Map(Object.entries(previous.keep ?? {}).filter(([key]) => key.startsWith(keptField(''))).map(([key, picture]) => [key.slice(keptField('').length), picture]));
  for (const field of new Set([...were.keys(), ...Object.keys(job.pictures)])) {
    const picture = job.pictures[field];
    if (picture && were.get(field) !== picture.key) replace[pictureProperty(field)] = [addresses.get(picture.key)];
    // One that came from a file is not in the last form: empty then means that nobody could see it, not "none".
    if (!picture && last.fields[field]) gone.push(pictureProperty(field));
  }
  for (const { property, field, values } of textProperties(job)) {
    const before = last.fields[field];
    if (property === 'mp-slug') {
      if (values && text(before) !== values[0]) replace[property] = values;
    } else if (property === 'category') {
      const tags = tagsOf(before);
      if (values && !same(values, tags)) replace[property] = values;
      if (!values && tags.length) gone.push(property);
    } else if (typeof job.fields[field] === 'boolean') {
      if ((before === true) !== job.fields[field]) replace[property] = values!;
    } else {
      if (values && (text(before) !== values[0] || (job.force && field === 'digest'))) replace[property] = values;
      // A summary that was the document's first words is not in the last form, but it is at the site.
      if (!values && (text(before) || (field === 'digest' && before === undefined))) gone.push(property);
    }
  }
  // Many sites make the address anew from a title that is replaced, and every link to the post would break.
  if (retitled && !replace['mp-slug'] && honours(config, 'mp-slug')) {
    const slug = text(job.fields.slug) || slugIn(address);
    if (slug) replace['mp-slug'] = [slug];
  }
  return { replace, gone };
}

// ---- sending --------------------------------------------------------------------------------------------------------

/** Makes the post: the answer, and its address. */
async function create(site: Site, properties: Properties, config: SiteConfig, ctx: SendContext, timing: MicropubTiming): Promise<{ answer: Answer; address: string }> {
  const key = randomUUID();
  const once = async (): Promise<Answer | SendFailure> => {
    try {
      const answer = await site.ask({ json: { type: ['h-entry'], properties }, headers: { 'idempotency-key': `"${key}"` }, creates: true, byStatus: true, timeoutMs: UPLOAD_MS });
      return answer.status < 500 ? answer : site.unclear(`answered with an error of its own (HTTP ${answer.status})`, `a new post: HTTP ${answer.status}`, answer);
    } catch (error) {
      if (error instanceof SendFailure && error.code === 'uncertain' && !ctx.signal.aborted) return error;
      throw error;
    }
  };
  let outcome = await once();
  if (outcome instanceof SendFailure && config.own.idempotency) {
    await pause(timing.againMs, ctx.signal, site.host, true);
    const again = await once().catch((error: unknown) => {
      if (ctx.signal.aborted) throw error;
      return null;
    });
    // Only its address settles it: a refusal of the second one says nothing of the first.
    if (again && !(again instanceof SendFailure) && again.ok) outcome = again;
  }
  if (outcome instanceof SendFailure) throw outcome;
  if (!outcome.ok) throw site.refusal(outcome, { what: 'the post', field: 'text' });
  const address = site.addressOf(outcome);
  if (!address) throw site.unclear(`answered HTTP ${outcome.status} without the address of the post`, 'a new post: no Location', outcome);
  return { answer: outcome, address };
}

/**
 * Refuses to replace a post that is gone, or that was changed at the site since the last send. Answers where the post is
 * now as far as the site says: a draft made at `?p=12` has an address with a name in it once someone published it.
 */
async function compare(site: Site, job: SendJob): Promise<string> {
  const previous = job.previous!;
  // Not read back last time either: this site does not answer that, and an update is all there is to try.
  if (!previous.version) return previous.id;
  const now = await site.source(previous.id);
  if (!now) throw new SendFailure('previous_gone', `The post from last time is not at ${site.host} any more.`, { fix: 'Send it as a new one.' });
  const change = changeBetween(previous.version, now.version);
  const { url } = now.properties;
  if (change === 'none' || job.force) return site.webAddress(Array.isArray(url) ? url[0] : url) ?? previous.id;
  throw new SendFailure(
    'remote_changed',
    change === 'text'
      ? `The text of the post was changed at ${site.host} since the last send. Sending again replaces it.`
      : `Something was done to the post at ${site.host} since the last send. It may only have been published, or its tags changed; its text is the same as far as the site says.`,
    { fix: 'Look at it first. Then replace it all the same, or send this as a new one.' },
  );
}

/**
 * How the post stands now, for the next send to compare with; undefined when the site does not say. The post is there
 * by now, so nothing that goes wrong here is a failure of the send. `stale`: the version before a change the site has
 * only taken in yet, which is worth another look.
 */
async function versionNow(site: Site, address: string, ctx: SendContext, timing: MicropubTiming, stale?: string): Promise<string | undefined> {
  ctx.progress('wait');
  let version: string | undefined;
  try {
    for (let tried = 1; ; tried++) {
      version = (await site.source(address))?.version;
      if ((version && version !== stale) || tried >= timing.sourceTries) return version;
      await pause(timing.sourceWaitMs, ctx.signal, site.host);
    }
  } catch (error) {
    ctx.log(`the post could not be read back: ${error instanceof SendFailure ? error.message : 'an unknown error'}`);
    return version;
  }
}

/** What `remote.keep` holds for the next send: the address of each file in the post, and which picture each field has. */
function keepOf(job: SendJob, addresses: Map<string, string>): Record<string, string> {
  const names = namesOf(job.article!);
  const before = Object.entries(job.previous?.keep ?? {}).filter(([key]) => key.startsWith(keptField('')) && !job.last?.fields[key.slice(keptField('').length)]);
  return Object.fromEntries([
    ...[...addresses].filter(([key]) => !names.has(key)),
    ...before,
    ...Object.entries(job.pictures).map(([field, picture]) => [keptField(field), picture.key] as const),
  ]);
}

async function deliver(job: SendJob, ctx: SendContext, timing: MicropubTiming): Promise<SendOutcome> {
  const site = new Site(ctx);
  ctx.progress('connect');
  const config = await site.config();
  // Again, with what the site says now: the form may show what it said ten minutes ago.
  check(job, siteDescription(config, site.host));
  const { previous } = job;
  const stands = previous ? await compare(site, job) : '';

  const addresses = await uploadFiles(filesOf(job), namesOf(job.article!), site, config, previous?.keep ?? {}, ctx);
  const filled = filledText(job.article!, addresses);
  const content = contentOf(filled);
  const notes: SendNote[] = [
    ...(filled.pictures ? [{ code: 'dropped', what: 'image', count: filled.pictures } as const] : []),
    ...(filled.videos ? [{ code: 'kept_as_text', what: 'video (the site did not take the file)', count: filled.videos } as const] : []),
  ];
  const keep = keepOf(job, addresses);
  ctx.progress('create');

  if (!previous) {
    const draft = willDraft(job, config.drafts);
    const { answer, address } = await create(site, newPost(job, config, content, addresses), config, ctx, timing);
    // A draft's address may open for nobody before it is published; some sites answer one that does.
    const url = (draft ? site.webAddress(answer.body.preview) : undefined) ?? address;
    const version = await versionNow(site, address, ctx, timing);
    return { state: draft ? 'draft' : 'created', remote: { id: address, url, keep, ...(version ? { version } : {}) }, url, notes: [...notes, ...later(answer)] };
  }

  const { replace, gone } = changesOf(job, config, content, addresses, stands);
  // Not `creates`: the same text put into the same post twice is the same post.
  const answer = await site.ask({ json: { action: 'update', url: previous.id, replace, ...(gone.length ? { delete: gone } : {}) }, byStatus: true, timeoutMs: UPLOAD_MS });
  if (!answer.ok) throw updateRefused(site, answer, !!previous.version);
  const moved = site.addressOf(answer);
  const id = moved ?? previous.id;
  const url = moved && moved !== previous.id ? moved : (previous.url ?? id);
  const version = await versionNow(site, id, ctx, timing, answer.status === 202 ? previous.version : undefined);
  return { state: 'updated', remote: { id, url, keep, ...(version ? { version } : {}) }, url, notes: [...notes, ...later(answer)] };
}

/** `202`: the site has the post and builds its page a little later. */
const later = (answer: Answer): SendNote[] => (answer.status === 202 ? [{ code: 'warning', what: 'The site has taken the post and is still building its page: it opens a little later.', count: 1 }] : []);

/** An update the site refused. `seen`: the post was there a moment ago; otherwise it may be that it is not any more. */
function updateRefused(site: Site, answer: Answer, seen: boolean): SendFailure {
  const { status } = answer;
  if (status === 404 || status === 410) return new SendFailure('previous_gone', `The post from last time is not at ${site.host} any more.${site.words(answer)}`, { fix: 'Send it as a new one.', log: `${site.host}: an update: HTTP ${status}` });
  const refusal = site.refusal(answer, { what: 'the change of the post', field: 'text' });
  if (seen || refusal.code !== 'invalid_request') return refusal;
  return new SendFailure('invalid_request', refusal.message, {
    fix: 'The post may have been deleted there, or the site takes no changes: send it as a new one.',
    ...(refusal.data ? { data: refusal.data } : {}),
    ...(refusal.log ? { log: refusal.log } : {}),
  });
}

export const micropubWith = (timing: Partial<MicropubTiming> = {}): SendProvider => {
  const times = { ...TIMING, ...timing };
  return {
    info: micropubInfo,
    called: siteName,
    checkSettings: (settings) => void endpointOf(settings),
    check,
    async describe(ctx) {
      const site = new Site(ctx);
      return siteDescription(await site.config(), siteName(ctx.settings) ?? site.host);
    },
    /** Only asks what the site takes. A site may answer that to anyone, so it does not show that the token may post. */
    async test(ctx) {
      ctx.progress('connect');
      const { own, drafts, media } = await new Site(ctx).config();
      return { ...(own.label ? { label: own.label } : {}), drafts, ...(media ? { mediaHost: media.host } : {}) };
    },
    deliver: (job, ctx) => deliver(job, ctx, times),
    examine: (ctx, examination) => examineSite(ctx, examination, times),
  };
};

export const micropub: SendProvider = micropubWith();
