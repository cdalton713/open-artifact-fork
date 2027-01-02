/**
 * Sending with a program of the person's: `<program> [args] describe` says what it takes, `<program> [args] run` sends
 * one document, its request on standard input and its answer on standard output as JSON lines (`SEND_COMMAND` in the
 * protocol). It runs as a media source's command does (`media/command.ts`): no shell, a new empty folder, a short list
 * of environment variables, a process group of its own that a cancel or the time limit ends whole. The key is in
 * `OPEN_ARTIFACTS_SEND_KEY` only. To the send service it is a {@link SendProvider} like any other.
 */

import {
  isSendFormat,
  SEND_COMMAND,
  SEND_ERROR_CODES,
  SEND_FORMATS,
  SEND_KEY_ENV,
  type ArticleOptions,
  type ArticlePictureLimits,
  type ArticleVideoLimits,
  type SendChoice,
  type SendCommandDescription,
  type SendCommandRequest,
  type SendErrorCode,
  type SendField,
  type SendResult,
  type SendTargetConfig,
} from '@openartifactsai/protocol';
import { CHILD_ENV, childEnv, PROGRAM_OUTPUT_MB, programOf, runProgram, type ProgramEnd } from '../media/command.ts';
import { placeName } from '../person-step.ts';
import { sendNotesOf } from './files.ts';
import { SendFailure, type SendContext, type SendJob, type SendOutcome, type SendProvider } from './provider.ts';
import { CONTROLS } from './providers/http.ts';

/** How long a program may take to say what it takes. */
const DESCRIBE_LIMIT_MS = 15_000;
/** How long one send may take, whatever it goes through; the send service ends it then. */
export const SEND_LIMIT_MS = 10 * 60_000;

/** What a program is told besides what every provider is. */
export interface ProgramSendContext extends SendContext {
  artifact?: string;
  tab?: string;
  /** Its own words for where it is. */
  words?(step: string | undefined, done?: number, total?: number): void;
}

export interface SendProgramOptions {
  /** The daemon's environment, of which it gets a few variables. */
  env?: NodeJS.ProcessEnv;
  tmpRoot?: string;
  limitMs?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const line = (value: unknown, max: number): string | undefined => (typeof value === 'string' && value.trim() ? value.replace(CONTROLS, ' ').trim().slice(0, max) : undefined);
const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined);
/** Only an address a browser opens as a page: what a program or a service answers becomes a link. */
export const webAddress = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || value.length > 4096) return undefined;
  try {
    return /^https?:$/.test(new URL(value).protocol) ? value : undefined;
  } catch {
    return undefined;
  }
};

const FIELD_TYPES: readonly SendField['type'][] = ['text', 'textarea', 'picture', 'switch', 'choice'];
const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const VIDEO_TYPES = ['video/mp4', 'video/webm'];
/** How many fields a description may have. */
export const FIELDS_MOST = 40;
/** How an article is made for a program that does not say. */
const ARTICLE_DEFAULTS: ArticleOptions = { pictures: { types: PICTURE_TYPES }, links: 'keep' };

/**
 * Makes the error for a part of a description that is wrong. A program's description is one its author corrects, so any
 * error refuses all of it; a site's (`providers/micropub.ts`) loses that part only. Both are checked part by part here.
 */
export type WrongPart = (what: string) => SendFailure;

/** The types and limits of a picture or a video: `{types, maxBytes, maxWidth}`. */
function limitsOf(value: unknown, at: string, known: readonly string[], limits: readonly ('maxBytes' | 'maxWidth')[], wrong: WrongPart): ArticlePictureLimits {
  const types = isRecord(value) && Array.isArray(value.types) ? known.filter((type) => (value.types as unknown[]).includes(type)) : [];
  if (!isRecord(value) || !types.length) throw wrong(`${at}.types: some of ${known.join(', ')}.`);
  const out: ArticlePictureLimits = { types };
  for (const limit of limits) {
    if (value[limit] === undefined) continue;
    out[limit] = atLeastOne(value[limit], `${at}.${limit}`, wrong);
  }
  return out;
}

export const pictureLimitsOf = (value: unknown, at: string, wrong: WrongPart): ArticlePictureLimits => limitsOf(value, at, PICTURE_TYPES, ['maxBytes', 'maxWidth'], wrong);
export const videoLimitsOf = (value: unknown, at: string, wrong: WrongPart): ArticleVideoLimits => limitsOf(value, at, VIDEO_TYPES, ['maxBytes'], wrong);

/** A whole number above 0. */
export function atLeastOne(value: unknown, at: string, wrong: WrongPart): number {
  const number = Math.floor(count(value) ?? 0);
  if (!number) throw wrong(`${at}: a number above 0.`);
  return number;
}

/** What a target calls itself, on one line. */
export const labelPart = (value: unknown): string | undefined => line(value, 80);

/** One field of a form. */
export function fieldPart(field: unknown, at: string, wrong: WrongPart): SendField {
  if (!isRecord(field)) throw wrong(`${at}: an object.`);
  const name = field.name;
  if (typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(name)) throw wrong(`${at}.name: letters, digits, dash and underscore, a letter first (up to 40).`);
  if (name === 'title') throw wrong(`${at}.name: every send has a title already.`);
  const type = field.type ?? 'text';
  if (!FIELD_TYPES.includes(type as SendField['type'])) throw wrong(`${at}.type: ${FIELD_TYPES.join(', ')}.`);
  const choices = Array.isArray(field.choices)
    ? field.choices.slice(0, 100).flatMap((choice: unknown): SendChoice[] => (isRecord(choice) && line(choice.id, 200) ? [{ id: String(choice.id), label: line(choice.label, 200) ?? String(choice.id) }] : []))
    : [];
  if (type === 'choice' && !choices.length) throw wrong(`${at}.choices: at least one {"id", "label"}.`);
  const help = line(field.help, 500);
  const maxLength = count(field.maxLength);
  return {
    name,
    label: line(field.label, 80) ?? name,
    type: type as SendField['type'],
    ...(field.required === true ? { required: true } : {}),
    ...(field.newOnly === true ? { newOnly: true } : {}),
    ...(maxLength ? { maxLength: Math.floor(maxLength) } : {}),
    // Another one is of a newer version: the field is asked as a plain text.
    ...(type === 'text' && field.format === 'url' ? { format: 'url' as const } : {}),
    ...(help ? { help } : {}),
    ...(type === 'choice' ? { choices } : {}),
  };
}

/** How an article is made for a program. */
function articlePart(value: unknown, wrong: WrongPart): ArticleOptions {
  const article = isRecord(value) ? value : {};
  const pictures = pictureLimitsOf(article.pictures, 'article.pictures', wrong);
  for (const [name, values] of [['links', ['notes', 'keep']], ['look', ['styled', 'plain']], ['markdown', [true, false]]] as const) {
    if (article[name] !== undefined && !(values as readonly unknown[]).includes(article[name])) throw wrong(`article.${name}: ${values.join(' or ')}.`);
  }
  return {
    pictures,
    links: (article.links as ArticleOptions['links'] | undefined) ?? 'keep',
    ...(article.look !== undefined ? { look: article.look as 'styled' | 'plain' } : {}),
    ...(article.markdown !== undefined ? { markdown: article.markdown as boolean } : {}),
    ...(article.videos !== undefined ? { videos: videoLimitsOf(article.videos, 'article.videos', wrong) } : {}),
  };
}

/** What a program says of itself, checked; throws with what is wrong, for the person who writes it. */
export function sendDescriptionOf(value: unknown): SendCommandDescription {
  const wrong: WrongPart = (what) => new SendFailure('upstream_error', `The program's description is wrong: ${what}`, { fix: 'Correct what it answers to describe.' });
  if (!isRecord(value)) throw wrong('an object is needed.');
  const out: SendCommandDescription = {};
  const label = labelPart(value.label);
  if (label) out.label = label;
  if (value.format !== undefined) {
    if (!isSendFormat(value.format)) throw wrong(`format: ${SEND_FORMATS.join(', ')}.`);
    out.format = value.format;
  }
  if (value.article !== undefined) out.article = articlePart(value.article, wrong);
  if (value.titleMax !== undefined) out.titleMax = atLeastOne(value.titleMax, 'titleMax', wrong);
  for (const [name, values] of [['update', ['replace', 'none']], ['leaves', ['draft', 'document']]] as const) {
    if (value[name] !== undefined && !(values as readonly unknown[]).includes(value[name])) throw wrong(`${name}: ${values.join(' or ')}.`);
  }
  if (value.update !== undefined) out.update = value.update as 'replace' | 'none';
  if (value.leaves !== undefined) out.leaves = value.leaves as 'draft' | 'document';
  if (value.fields !== undefined) {
    if (!Array.isArray(value.fields) || value.fields.length > FIELDS_MOST) throw wrong(`fields: a list of up to ${FIELDS_MOST}.`);
    out.fields = value.fields.map((field: unknown, i) => fieldPart(field, `fields[${i}]`, wrong));
    out.fields.forEach(({ name }, i) => {
      if (out.fields!.findIndex((other) => other.name === name) !== i) throw wrong(`fields[${i}].name: ${name} is there twice.`);
    });
  }
  return out;
}

/** What a program answered, or the failure it ended with. */
function answerOf(end: ProgramEnd, what: { label: string; limitMs: number; log(line: string): void }): unknown {
  const { answer, outcome, stderr } = end;
  const { label } = what;
  if (stderr) what.log(`${label} said: ${stderr.slice(-2000)}`);
  if (outcome.reason === 'aborted') throw new SendFailure('cancelled', 'The send was cancelled.');
  if (outcome.reason === 'timeout') throw new SendFailure('timeout', `${label} took longer than ${Math.round(what.limitMs / 1000)} seconds; it was stopped.`);
  if (outcome.reason === 'overflow') throw new SendFailure('upstream_error', `${label} wrote more than ${PROGRAM_OUTPUT_MB} MB to its standard output; it was stopped.`);
  if (outcome.reason === 'spawn_error') {
    throw new SendFailure('upstream_error', `${label} could not be started.`, { fix: `Check the program's path in ${placeName('settings', 'Settings → Send targets')}.`, ...(outcome.error ? { log: outcome.error.message } : {}) });
  }
  if (answer?.error !== undefined) {
    const error = isRecord(answer.error) ? answer.error : {};
    const code = (SEND_ERROR_CODES as readonly unknown[]).includes(error.code) ? (error.code as SendErrorCode) : 'upstream_error';
    const fix = line(error.fix, 500);
    throw new SendFailure(code, line(error.message, 1000) ?? `${label} failed.`, fix ? { fix } : {});
  }
  if (answer?.result === undefined) {
    throw new SendFailure('upstream_error', `${label} ${outcome.code !== null ? `ended with code ${outcome.code}` : `ended (${outcome.signal ?? 'no code'})`} without an answer.`, { fix: 'What it wrote to its standard error is in logs/daemon.log in the Open Artifacts home folder.' });
  }
  return answer.result;
}

/** Asks a program what it takes. */
export async function describeSendProgram(target: SendTargetConfig, ctx: Pick<SendContext, 'settings' | 'secrets' | 'signal' | 'log'>, options: SendProgramOptions = {}): Promise<SendCommandDescription> {
  const limitMs = options.limitMs ?? DESCRIBE_LIMIT_MS;
  const label = target.label ?? 'The program';
  return sendDescriptionOf(
    await run(target, ctx, options, {
      verb: SEND_COMMAND.describe,
      limitMs,
      input: { v: SEND_COMMAND.version, config: ctx.settings },
      label,
    }),
  );
}

function run(
  target: SendTargetConfig,
  ctx: Pick<SendContext, 'secrets' | 'signal' | 'log'>,
  options: SendProgramOptions,
  what: { verb: string; limitMs: number; input: unknown; label: string; onProgress?(progress: unknown): void },
): Promise<unknown> {
  const env = options.env ?? process.env;
  const key = ctx.secrets.key;
  const program = programOf(target.command!, env.HOME || env.USERPROFILE || undefined);
  return runProgram({
    program,
    verb: what.verb,
    lines: what.verb === SEND_COMMAND.run,
    input: () => what.input,
    ...(key ? { key } : {}),
    env: childEnv(env, CHILD_ENV, { name: SEND_KEY_ENV, value: key }, program.node === true),
    timeoutMs: what.limitMs,
    signal: ctx.signal,
    folder: 'open-artifacts-send-program-',
    ...(options.tmpRoot ? { tmpRoot: options.tmpRoot } : {}),
    ...(what.onProgress ? { onProgress: what.onProgress } : {}),
    use: (end) => answerOf(end, { label: what.label, limitMs: what.limitMs, log: ctx.log }),
  });
}

/** What a program takes and leaves, from its target and from what it says of itself (`null` when it has not said). */
export function programInfo(name: string, target: SendTargetConfig, description: SendCommandDescription | null): SendProvider['info'] {
  const format = target.format ?? description?.format ?? 'markdown';
  return {
    id: 'command',
    label: target.label ?? description?.label ?? name,
    format,
    ...(format === 'article' ? { article: description?.article ?? ARTICLE_DEFAULTS } : {}),
    ...(description?.titleMax ? { titleMax: description.titleMax } : {}),
    settings: [],
    fields: description?.fields ?? [],
    update: description?.update ?? 'none',
    leaves: description?.leaves ?? 'document',
  };
}

/** A program of the person's as a provider. */
export function sendProgram(name: string, target: SendTargetConfig, description: SendCommandDescription | null, options: SendProgramOptions = {}): SendProvider {
  const info = programInfo(name, target, description);
  return {
    info,
    async test(ctx) {
      await describeSendProgram(target, ctx, options);
    },
    async deliver(job: SendJob, ctx: ProgramSendContext): Promise<SendOutcome> {
      const request: SendCommandRequest = {
        v: SEND_COMMAND.version,
        config: ctx.settings,
        doc: { title: job.title, language: job.language, artifact: ctx.artifact ?? '', ...(ctx.tab ? { tab: ctx.tab } : {}) },
        file: { path: job.file.path, mime: job.file.mime, format: job.format },
        ...(job.article ? { pictures: job.article.pictures.map(({ file: _, ...picture }) => picture) } : {}),
        fields: { ...job.fields, ...Object.fromEntries(Object.entries(job.pictures).map(([field, picture]) => [field, picture.path])) },
        previous: job.previous ? { id: job.previous.id, ...(job.previous.url ? { url: job.previous.url } : {}) } : null,
      };
      const answer = await run(target, ctx, options, {
        verb: SEND_COMMAND.run,
        // The send's own limit ends it first, with everything else it does; this one is for a caller without it.
        limitMs: options.limitMs ?? SEND_LIMIT_MS + 60_000,
        input: request,
        label: info.label,
        onProgress: (progress) => {
          const step = isRecord(progress) ? progress : {};
          ctx.words?.(line(step.step, 200), count(step.done), count(step.total));
        },
      });
      const result = isRecord(answer) ? answer : {};
      const url = webAddress(result.url);
      const states: readonly SendResult['state'][] = ['draft', 'created', 'updated'];
      return {
        state: states.find((state) => state === result.state) ?? (job.previous ? 'updated' : info.leaves === 'draft' ? 'draft' : 'created'),
        // A program that answers no id cannot be asked to replace it: the next send makes a new one.
        remote: { id: typeof result.id === 'number' ? String(result.id) : line(result.id, 2000) ?? '', ...(url ? { url } : {}) },
        notes: sendNotesOf(result.notes),
      };
    },
  };
}
