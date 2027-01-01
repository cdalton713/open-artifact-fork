/**
 * The agent's calls on a doc (`create`, `read`, `update`, `delete`, `batch`, `export`, `import`, `coverage`): on the open doc's
 * host when the server has it open, so its pages hear of a write at once, else on the folder.
 */
import fs from 'node:fs';
import { VisualError, previewVisual } from './visuals.ts';
import { visualPng } from './visual-png.ts';
import { duplicateDoc } from './duplicate.ts';
import path from 'node:path';
import type { WorkspaceDirectory } from '@openartifactsai/protocol/workspace-files';
import { type CallOutcome, type DocPerson, birth, exportMarkdown, rebirth, runCall } from './calls.ts';
import type { DocHost } from './host.ts';
import { articleOptionsOf, docFacts, exportArticle, makeArticlePictures } from './article.ts';
import { CaptionsError, readCaptionFile } from '../captions.ts';
import { rangesOf, tabCoverage } from './coverage.ts';
import { ExportRefusal } from './export.ts';
import { DocStore, StoreError, docDirOf, isDocFolder } from './store.ts';
import { DocTransferError, IMPORT_MAX_BYTES, exportDocFile, importIntoFolder, isExportFormat, isPaper, type ExportFormat } from './transfer.ts';

type Json = Record<string, unknown>;

/** Where exports go when the call names no file: `<artifact>/exports/`. */
export const EXPORTS_DIR = 'exports';

export const DOC_ACTIONS = [
  {
    name: 'duplicate',
    title: 'Copy the document into an independent folder beside it',
    effect: 'write',
    schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'create',
    title: 'Start the doc with {call: {name, doc: {markdown, blocks?}, batch?}}, or create a drawing under a tab with engine: widget',
    effect: 'write',
    schema: { type: 'object', properties: { call: { type: 'object', description: 'Start with {name, doc: {markdown, blocks?}, batch?: [members]} or add {object: node, engine: widget, payload: {parent, visual}}.' } }, required: ['call'] },
  },
  {
    name: 'read',
    title: 'Read the doc, a drawing (engine: widget), or a tab: {call: {ref?: {object: "node", id: <tab>}, payload?: {kind: outline|view|search|markdown|history|suggestions}}}',
    effect: 'read',
    schema: { type: 'object', properties: { call: { type: 'object', description: '{ref?, payload?}; without ref, the doc and its tabs.' } } },
  },
  {
    name: 'update',
    title: 'Ops on a tab body ({call: {tab?, ops, ifRev?}}), or a change to a drawing, a tab, a dropdown list or the doc: {call: {ref, payload}}',
    effect: 'write',
    schema: { type: 'object', properties: { call: { type: 'object', description: '{tab?, ops, ifRev?} for a tab body, or {ref: {object, id}, payload: {ops, ifRev?} | …}.' } }, required: ['call'] },
  },
  {
    name: 'delete',
    title: 'Remove a tab: {call: {ref: {object: "file", id}}}',
    effect: 'write',
    schema: { type: 'object', properties: { call: { type: 'object', description: '{ref: {object: "file", id}}.' } }, required: ['call'] },
  },
  {
    name: 'batch',
    title: 'Several members in one transaction: {call: {batch: [members]}} (tabs, drawings, dropdown lists, ops)',
    effect: 'write',
    schema: { type: 'object', properties: { call: { type: ['object', 'array'], description: '{batch: [{verb, object | ref, payload, $lid?}, …]}, or the list of members alone.' } }, required: ['call'] },
  },
  {
    name: 'export',
    title: 'The doc as markdown, Word, PDF or a page to print: {format?, tab?, paper?, out?}; returns the file written',
    effect: 'read',
    schema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['markdown', 'docx', 'pdf', 'html', 'text', 'article'], description: 'article is for programs: HTML with inline styles, or in tags alone, in a folder with its pictures.' },
        tab: { type: 'string', description: 'One tab (its id or name); default every tab.' },
        paper: { type: 'string', enum: ['a4', 'letter'] },
        out: { type: 'string', description: 'Absolute path of the file (for article, of a folder); default <artifact>/exports/<name>. Markdown without out is answered inline.' },
        title: { type: 'string', description: "For article: its title, when not the doc's." },
        links: { type: 'string', enum: ['notes', 'keep'], description: 'For article: links as a numbered list at the end, or kept.' },
        pictures: { type: 'object', description: 'For article: what its pictures must be: {types, maxBytes?, maxWidth?}.' },
        look: { type: 'string', enum: ['styled', 'plain'], description: 'For article: plain is tags without styles, for a site with a look of its own; default styled.' },
        markdown: { type: 'boolean', description: 'For article: also the text as Markdown.' },
        videos: { type: 'object', description: 'For article: the uploaded videos that go along as files: {types, maxBytes?}. Without it none does.' },
        facts: { type: 'boolean', description: 'Answer {facts: {title, digest, tabs, only?, pictures, properties?}} and write nothing.' },
      },
    },
  },
  {
    name: 'import',
    title: 'A .md, .docx or .pdf as a new tab, or as the doc when the folder holds none: {file, name?}',
    effect: 'write',
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Absolute path of the file.' },
        name: { type: 'string', description: "The new tab's name (or the new doc's)." },
      },
      required: ['file'],
    },
  },
  {
    name: 'coverage',
    title: "How much of a recording an edited transcript in a tab kept, per chapter: {tab, source, skip?}; each ## section says its start time, and flags name the ones to go back to",
    effect: 'read',
    schema: {
      type: 'object',
      properties: {
        tab: { type: 'string', description: 'The transcript\'s tab: its id or name.' },
        source: { type: 'string', description: 'Absolute path of the captions or transcript it was written from (what read-captions wrote, or the caption file).' },
        skip: { type: 'array', items: { type: 'string' }, description: 'Minutes that are not the conversation, such as a sponsor\'s message: ["31:58-34:30"].' },
        floor: { type: 'number', description: 'Words kept per word said below which a chapter is flagged; default by the two languages.' },
      },
      required: ['tab', 'source'],
    },
  },
] as const;

export type DocActionName = (typeof DOC_ACTIONS)[number]['name'];

export const isDocAction = (name: string): name is DocActionName => DOC_ACTIONS.some((action) => action.name === name);

export interface DocActionContext {
  /** The artifact folder (the doc is in its `doc/`). */
  root: string;
  owner: DocPerson;
  /** The open doc, when the server has it open. */
  host?: DocHost;
  workspace?: WorkspaceDirectory | undefined;
  hosted?: boolean;
}

export interface DocActionAnswer {
  status: number;
  body: Json;
}

const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

const refused = (status: number, code: string, message: string): DocActionAnswer => ({ status, body: { ok: false, code, message } });

const answerOf = (outcome: CallOutcome): DocActionAnswer => ({ status: outcome.status, body: outcome.body as Json });

function openStore(root: string): DocStore | DocActionAnswer {
  try {
    return DocStore.open(docDirOf(root));
  } catch (error) {
    if (error instanceof StoreError && error.code === 'NOT_A_DOC') return refused(404, 'not_a_doc', `${root} holds no doc yet: start it with create.`);
    throw error;
  }
}

/**
 * A call in the form the doc's calls take, from the shorter ones the command line takes too (SKILL.md, The calls):
 * an update of a tab's body as `{tab?, ops, ifRev?, suggest?}` (without a tab, the first one), and a batch as the
 * list of its members. So the JSON a command takes is what the action of the same name takes.
 */
function wholeCall(name: DocActionName, call: unknown): Json {
  if (name === 'batch' && Array.isArray(call)) return { batch: call };
  if (!isRecord(call)) return {};
  if (name !== 'update' || isRecord(call.ref) || !(Array.isArray(call.ops) || isRecord(call.payload))) return call;
  const { tab: _tab, ...payload } = isRecord(call.payload) ? call.payload : call;
  return { ref: { object: 'node', id: typeof call.tab === 'string' ? call.tab : '' }, payload };
}

/** Runs one of the agent's calls on the doc in `root` and answers its JSON (`ok: false` with a code when refused). */
export async function runDocAction(name: DocActionName, args: Json, context: DocActionContext): Promise<DocActionAnswer> {
  const { root, owner, host } = context;
  switch (name) {
    case 'duplicate': {
      if (typeof args.name !== 'string' || !args.name.trim() || args.name.length > 256) return refused(400, 'bad_name', 'Enter a document name of up to 256 characters.');
      const store = host?.store ?? openStore(root);
      const name = args.name.trim();
      return store instanceof DocStore ? { status: 201, body: store.exclusive(() => duplicateDoc(store, name, context.workspace)) } : store;
    }
    case 'create': {
      const call = args.call;
      if (isRecord(call) && call.engine === 'widget' && call.object === 'node') {
        const create = { ...call, tool: 'create' };
        if (host) return answerOf(host.agentCall(create));
        const store = openStore(root);
        return store instanceof DocStore ? answerOf(store.exclusive(() => runCall(store, create, owner))) : store;
      }
      if (host) return answerOf(host.agentBirth(call));
      const dir = docDirOf(root);
      if (!isDocFolder(dir)) return answerOf(birth(dir, call, owner));
      const store = openStore(root);
      return store instanceof DocStore ? answerOf(store.exclusive(() => rebirth(store, call, owner))) : store;
    }
    case 'read':
    case 'update':
    case 'delete':
    case 'batch': {
      const given = wholeCall(name, args.call);
      if (name === 'read' && given.engine === 'widget' && isRecord(given.payload) && given.payload.kind === 'screenshot') {
        const store = host?.store ?? openStore(root);
        if (!(store instanceof DocStore)) return store;
        const read = { ...given, tool: 'read', payload: {} };
        const result = store.exclusive(() => runCall(store, read, owner));
        if (result.status !== 200) return answerOf(result);
        try {
          const picture = previewVisual(store.root, result.body);
          const png = await visualPng(picture);
          return { status: 200, body: { ok: true, png: png.toString('base64'), width: picture.width, height: picture.height, errors: [] } };
        } catch (error) {
          if (error instanceof VisualError) return refused(409, error.code, error.message);
          return refused(409, 'unavailable', error instanceof Error ? error.message : 'Could not draw the preview.');
        }
      }
      const call = { ...given, tool: name };
      if (host) return answerOf(host.agentCall(call));
      const store = openStore(root);
      return store instanceof DocStore ? answerOf(store.exclusive(() => runCall(store, call, owner))) : store;
    }
    case 'export':
      return exportAction(args, context);
    case 'import':
      return importAction(args, context);
    case 'coverage':
      return coverageAction(args, context);
  }
}

/**
 * Why `out` is refused, or null. A relative path would be read against the folder this server runs in (the docs
 * type's own), not against the caller's: the file would land where nobody looks for it. The command line resolves the
 * path it is given before it asks.
 */
const RELATIVE_OUT = 'out is an absolute path: a relative one is not read against your folder. Give the whole path of the file to write.';
const outRefusal = (args: Json): DocActionAnswer | null => (typeof args.out === 'string' && args.out && !path.isAbsolute(args.out) ? refused(400, 'bad_request', RELATIVE_OUT) : null);

async function exportAction(args: Json, context: DocActionContext): Promise<DocActionAnswer> {
  const { root, owner, host, workspace, hosted } = context;
  const relative = outRefusal(args);
  if (relative) return relative;
  if (args.facts === true || args.format === 'article') return articleAction(args, context);
  const given = typeof args.format === 'string' ? (args.format === 'md' ? 'markdown' : args.format) : 'markdown';
  if (!isExportFormat(given)) return refused(400, 'bad_format', `No export as ${given}: markdown, docx, pdf, html or text.`);
  const format: ExportFormat = given;
  if (args.paper !== undefined && !isPaper(args.paper)) return refused(400, 'bad_paper', `No paper called ${String(args.paper)}: a4 or letter.`);
  const tab = typeof args.tab === 'string' && args.tab ? args.tab : undefined;
  const requested = typeof args.out === 'string' && args.out ? path.resolve(args.out) : undefined;
  const out = requested === undefined ? undefined : workspace?.resolve(requested) ?? requested;
  const store = host?.store ?? openStore(root);
  if (!(store instanceof DocStore)) return store;
  // What another process wrote is in the export (a write waits until the doc has been read).
  store.sync();
  if (format === 'markdown') {
    let markdown: string;
    try {
      markdown = exportMarkdown(store, owner, tab);
    } catch (error) {
      return refusalOf(error);
    }
    if (!out) return { status: 200, body: { ok: true, format, markdown } };
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, markdown);
    return { status: 200, body: { ok: true, out, format, bytes: Buffer.byteLength(markdown) } };
  }
  try {
    const file = await exportDocFile(store, owner, { format, ...(tab ? { tab } : {}), ...(isPaper(args.paper) ? { paper: args.paper } : {}) }, !hosted);
    const requested = out ?? path.join(root, EXPORTS_DIR, file.name);
    const into = workspace?.resolve(requested) ?? requested;
    fs.mkdirSync(path.dirname(into), { recursive: true });
    fs.writeFileSync(into, file.bytes);
    return {
      status: 200,
      body: { ok: true, out: into, format, bytes: file.bytes.length, ...(file.pages ? { pages: file.pages } : {}), ...(file.notes.length ? { notes: file.notes } : {}) },
    };
  } catch (error) {
    return refusalOf(error);
  }
}

/** `format: "article"`: the article and its pictures in a folder. `facts: true`: what a send form shows, no file. */
async function articleAction(args: Json, { root, owner, host, workspace, hosted }: DocActionContext): Promise<DocActionAnswer> {
  const options = articleOptionsOf(args);
  if (typeof options === 'string') return refused(400, 'bad_request', options);
  const given = (key: string) => (typeof args[key] === 'string' && args[key] ? args[key] : undefined);
  const tab = given('tab');
  const store = host?.store ?? openStore(root);
  if (!(store instanceof DocStore)) return store;
  store.sync();
  try {
    if (args.facts === true) return { status: 200, body: { ok: true, facts: docFacts(store, owner, tab) } };
    const { made } = (args.pictures ?? {}) as { made?: unknown };
    if (made !== undefined) {
      if (typeof made !== 'string' || !path.isAbsolute(made)) return refused(400, 'bad_request', 'pictures.made is the absolute path of a folder.');
      const folder = workspace?.resolve(made) ?? made;
      return { status: 200, body: { ok: true, out: folder, format: 'article', pictures: await makeArticlePictures(store, owner, tab, folder, { allowBrowser: !hosted, workspace }) } };
    }
    const wanted = path.resolve(given('out') ?? path.join(root, EXPORTS_DIR, 'article'));
    const out = workspace?.resolve(wanted) ?? wanted;
    const { title, digest, language, characters, pictures, videos, notes } = await exportArticle(store, owner, { ...options, tab, title: given('title') }, out, { allowBrowser: !hosted, workspace });
    return { status: 200, body: { ok: true, out, format: 'article', title, digest, language, characters, pictures, ...(videos ? { videos } : {}), ...(notes.length ? { notes } : {}) } };
  } catch (error) {
    if (error instanceof ExportRefusal) return refused(error.status, error.code, error.message);
    return refusalOf(error);
  }
}

async function importAction(args: Json, { root, owner, host, workspace }: DocActionContext): Promise<DocActionAnswer> {
  if (typeof args.file !== 'string' || !path.isAbsolute(args.file)) return refused(400, 'missing_file', 'file is the absolute path of a .md, .docx or .pdf.');
  const file = workspace?.resolve(args.file) ?? args.file;
  let bytes: Uint8Array;
  try {
    bytes = fs.readFileSync(file);
  } catch {
    return refused(404, 'file_not_found', `No such file: ${args.file}`);
  }
  if (bytes.length > IMPORT_MAX_BYTES) return refused(413, 'too_large', `${args.file} is over ${IMPORT_MAX_BYTES / 1024 / 1024} MB.`);
  const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined;
  try {
    const body = await importIntoFolder({ root, owner, ...(host ? { host } : {}) }, { file, bytes, ...(name ? { name } : {}) });
    return { status: 200, body: body as unknown as Json };
  } catch (error) {
    return refusalOf(error);
  }
}

async function coverageAction(args: Json, { root, host, workspace }: DocActionContext): Promise<DocActionAnswer> {
  if (typeof args.tab !== 'string' || !args.tab) return refused(400, 'bad_ref', 'tab is the id or name of the tab that holds the transcript.');
  if (typeof args.source !== 'string' || !path.isAbsolute(args.source)) return refused(400, 'missing_file', 'source is the absolute path of the captions or transcript the tab was written from.');
  const skip = rangesOf(args.skip);
  if (!skip) return refused(400, 'bad_range', 'skip is a list of ranges like "31:58-34:30".');
  if (args.floor !== undefined && !(typeof args.floor === 'number' && args.floor >= 0 && args.floor <= 10)) return refused(400, 'bad_floor', 'floor is a number of words kept per word said, such as 0.6.');
  const store = host?.store ?? openStore(root);
  if (!(store instanceof DocStore)) return store;
  store.sync();
  try {
    const tab = store.findTab(args.tab);
    const source = await readCaptionFile(workspace?.resolve(args.source) ?? args.source);
    return { status: 200, body: { ok: true, ...tabCoverage(store, tab, source, { skip, ...(typeof args.floor === 'number' ? { floor: args.floor } : {}) }) } };
  } catch (error) {
    if (error instanceof CaptionsError) return refused(error.code === 'not_found' ? 404 : 400, error.code, error.message);
    return refusalOf(error);
  }
}

function refusalOf(error: unknown): DocActionAnswer {
  if (error instanceof DocTransferError) return refused(error.status, error.code, error.message);
  if (error instanceof StoreError) return refused(404, error.code.toLowerCase(), error.message);
  throw error;
}
