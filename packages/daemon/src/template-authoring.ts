/**
 * Making templates (types with `base`): `open-artifacts types new <id> --base <type>`, `types from <artifact>
 * --as-template` and `types from-skill <folder> --base <type>`. A template is a manifest with `base`, a `SKILL.md` that
 * says what the template adds to its base type (its flow, its style, its choices; not the base's file format), and an
 * optional `starter/` copied into each new artifact. Nothing of it runs: no page, no scripts.
 */

import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AUTHORING_GUIDE_URL,
  BUILTIN_TYPE_IDS,
  OpenArtifactsError,
  PROGRAM_EXTENSIONS,
  starterFolderOf,
  type ArtifactRecord,
  type ArtifactTypeManifest,
  type TypesFromResponse,
  type TypesNewResponse,
} from '@openartifactsai/protocol';
import { FILE_STARTER_BASES, STARTER_BASES } from './template-files.ts';
import { authoringRoot, checkNewTypeId, checkType, makeFolder, nameOf, scopeOf, writeAll, type Options } from './type-authoring.ts';
import { readFrontmatter, type ListedType } from './types.ts';

/**
 * The bases a call names: `"slides"`, `"docs,page"` or a list; each a built-in type id, no repeats, the first the
 * default. Throws `invalid_argument` for an empty or unknown one.
 */
export function basesOf(value: unknown, what = 'base'): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const out: string[] = [];
  for (const item of raw) {
    const id = typeof item === 'string' ? item.trim() : '';
    if (!id) continue;
    if (!BUILTIN_TYPE_IDS.includes(id)) {
      throw new OpenArtifactsError('invalid_argument', `${what}: ${JSON.stringify(id)} is not a built-in type: a template is built on one of ${BUILTIN_TYPE_IDS.join(', ')}.`);
    }
    if (!out.includes(id)) out.push(id);
  }
  if (!out.length) throw new OpenArtifactsError('invalid_argument', `${what}: the built-in type(s) the template is built on, e.g. slides, or docs,page.`);
  return out;
}

/** The manifest of a new template. */
function templateManifest(t: { id: string; uid: string; name: string; bases: string[]; description: string }): ArtifactTypeManifest & Record<string, unknown> {
  return {
    slug: t.id,
    uid: t.uid,
    name: t.name,
    title: t.name,
    description: t.description,
    version: '0.1.0',
    skill: 'SKILL.md',
    base: t.bases.length === 1 ? t.bases[0]! : t.bases,
    intents: [t.id],
    when: `The person asks for a ${t.name.toLowerCase()}.`,
    engines: { openArtifacts: '>=1' },
  };
}

const frontmatter = (id: string, description: string): string => `---\nname: ${id}\ndescription: >-\n  ${description.replace(/\s+/g, ' ').trim()}\n---\n`;

/** The `SKILL.md` draft of a new template: what it adds to its base, in three parts, and never the base's format. */
function templateSkill(t: { id: string; name: string; bases: string[]; description: string; from?: string }): string {
  const base = t.bases.join(' or ');
  const starter = t.bases.some((b) => STARTER_BASES.includes(b));
  return `${frontmatter(t.id, t.description)}
# ${t.name}

A template on ${base}: an artifact made with it is a ${base} artifact, and the ${base} type's own instructions, given
together with these, say how its files are written. Write here only what this template adds: its flow, its style and
its choices. Do not repeat the ${base} format.${t.from ? `\n\nMade from ${t.from}: describe what made that one work, so the next one is made the same way.` : ''}

## Flow

1. <What to ask the person for first, and what to read before writing.>
2. <The steps, in order, and when to show the page.>

## Style

- <Voice, look, length and structure: what makes a result of this template recognisable.>

## Choices

- <What to do when the material does not fit: what to leave out, what to keep, what to ask about.>
${starter ? `\n## Starting content\n\nEach new artifact starts with a copy of \`starter/\`${t.bases.length > 1 ? ' (`starter/<base>/` for each base)' : ''}: read it first, then change it to fit the person's material.\n` : ''}`;
}

export { AUTHORING_GUIDE_URL };

/**
 * The guide to making a template (`new-template`) or a type (`new-type`) on this computer: `reference/<name>.md` of
 * the open-artifacts skill this daemon runs from (the skill's `vendor/`, the npm package, a plugin's copy), or of the
 * repository's `skills/open-artifacts/` (a checkout). Null when neither is found.
 */
export function authoringGuide(name: keyof typeof AUTHORING_GUIDE_URL, from = dirname(fileURLToPath(import.meta.url))): string | null {
  let dir = from;
  for (let up = 0; up < 8; up++) {
    for (const candidate of [join(dir, 'reference', `${name}.md`), join(dir, 'skills', 'open-artifacts', 'reference', `${name}.md`)]) {
      if (existsSync(candidate)) return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Where a template's folder came from, for the prompt that has an agent build it out. */
export type TemplateStart = { from: 'blank' } | { from: 'artifact'; artifact: string } | { from: 'skill'; skill: string };

/** What the person can hand their agent to build a new template out: no blank to fill in, the agent asks what it lacks. */
export function templatePrompt(name: string, id: string, dir: string, bases: string[], start: TemplateStart = { from: 'blank' }): string {
  const starter = bases.some((b) => STARTER_BASES.includes(b));
  const begin =
    start.from === 'artifact'
      ? `It starts from my artifact ${start.artifact}, copied into ${starter ? 'starter/' : 'the folder'}: work out from it what this template is for and what makes the result good (ask me in one short question only if you cannot tell), then turn its example content into placeholders the next artifact replaces.`
      : start.from === 'skill'
        ? `It was made from the agent skill in ${start.skill}: keep what it does, and rewrite any step that ran one of its scripts as a step you do (or leave it out and tell me).`
        : 'Ask me in one short question what each artifact made with it should be, unless this message already says.';
  return [
    `Build out my Open Artifacts template "${name}" (${id}) in ${dir}: it makes ${bases.join(' or ')} artifacts.`,
    'Follow /open-artifacts new-template (reference/new-template.md in the open-artifacts skill).',
    begin,
    `Write its SKILL.md (the flow, the style and the choices it adds; not the ${bases[0]} format)${starter ? ', its starting content in starter/' : ''} and its manifest's description, when, inputs and start prompts.`,
    `When \`open-artifacts types check ${id} --for-share\` passes, make one example artifact with it, then tell me how to use it and how to share it.`,
  ].join(' ');
}

/** `types new <id> --base <type>`: a template folder (manifest with `base`, a `SKILL.md` draft, an empty `starter/`). */
export function newTemplate(args: { id: unknown; scope?: unknown; name?: unknown; project?: unknown; base: unknown }, o: Options): TypesNewResponse {
  const id = checkNewTypeId(args.id);
  const scope = scopeOf(args.scope);
  const bases = basesOf(args.base);
  const name = nameOf(args.name, id);
  const project = typeof args.project === 'string' && args.project ? resolve(args.project) : (o.workspace ?? null);
  const dir = makeFolder(authoringRoot(o.settings, scope, project), id);
  const uid = randomUUID();
  try {
    const description = `${name}: a template for ${bases.join(' or ')} artifacts.`;
    const written = writeAll(dir, {
      'artifact-type.json': `${JSON.stringify(templateManifest({ id, uid, name, bases, description }), null, 2)}\n`,
      'SKILL.md': templateSkill({ id, name, bases, description }),
    });
    // The starter folders, empty: the first content of each new artifact goes there (no `starter` key: the default).
    const starters = bases.filter((b) => STARTER_BASES.includes(b)).map((b) => starterFolderOf({ base: bases }, b));
    for (const folder of starters) mkdirSync(join(dir, ...folder.split('/')), { recursive: true });
    const check = checkType(dir, { ...o, workspace: scope === 'project' ? project : o.workspace });
    return { id, uid, scope, dir, files: [...written, ...starters.map((f) => `${f}/`)].sort(), check, prompt: templatePrompt(name, id, dir, bases) };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

// ---- types from <artifact> --as-template ----------------------------------------------------------------------------

/** What of an artifact's folder never goes into a starter: its bookkeeping, its database, its history, its comments. */
const NOT_STARTER = new Set(['db', 'history', '_agent', 'comments.json', 'exports', 'node_modules', '_blobs']);

/** The `/_blob/<id>` names a text file uses (a deck's pictures): those pictures go into the starter with it. */
const BLOB_REF = /\/_blob\/([A-Za-z0-9._-]+)/g;
const TEXT_FILE = /\.(html?|json|css|md|txt|svg|xml)$/i;

/**
 * `types from <artifact> --as-template`: a template on the artifact's own (built-in) type, the artifact's content
 * copied into `starter/`. Its bookkeeping, database, history and comments stay behind (`skipped`); of its uploads
 * (`_blobs/`) only the pictures its files use are copied. A `docs` artifact's starter is its doc as Markdown
 * (`markdown`, which the daemon exported through the docs type); the other bases take no starter.
 */
export function templateFromArtifact(
  record: ArtifactRecord,
  type: ListedType | null,
  args: { id: unknown; scope?: unknown; name?: unknown; project?: unknown; base?: unknown },
  o: Options,
  markdown?: string | null,
): TypesFromResponse {
  if (!type || type.scope !== 'builtin' || !BUILTIN_TYPE_IDS.includes(record.type)) {
    throw new OpenArtifactsError('unsupported', `${record.title} is a ${record.type} artifact: a template is made from an artifact of a built-in type (${BUILTIN_TYPE_IDS.join(', ')}).`);
  }
  const bases = args.base === undefined || args.base === null || args.base === '' ? [record.type] : basesOf(args.base);
  if (!bases.includes(record.type)) {
    throw new OpenArtifactsError('invalid_argument', `base: ${record.title} is a ${record.type} artifact, so the template's bases include ${record.type} (its content becomes that base's starter).`);
  }
  const id = checkNewTypeId(args.id);
  const scope = scopeOf(args.scope);
  const name = nameOf(args.name, id);
  const project = typeof args.project === 'string' && args.project ? resolve(args.project) : (o.workspace ?? null);
  const dir = makeFolder(authoringRoot(o.settings, scope, project), id);
  const uid = randomUUID();
  const notes: string[] = [];
  try {
    const description = `${name}: a template for ${bases.join(' or ')} artifacts, made from "${record.title}".`;
    const written = writeAll(dir, {
      'artifact-type.json': `${JSON.stringify(templateManifest({ id, uid, name, bases, description }), null, 2)}\n`,
      'SKILL.md': templateSkill({ id, name, bases, description, from: `the ${record.type} artifact "${record.title}"` }),
    });
    const folder = starterFolderOf({ base: bases }, record.type);
    const starterDir = join(dir, ...folder.split('/'));
    const copied: string[] = [];
    let skipped: string[] = [];
    if (FILE_STARTER_BASES.includes(record.type)) {
      const content = copyArtifactContent(record.root, starterDir);
      copied.push(...content.copied);
      skipped = content.skipped;
      if (!copied.length) notes.push(`${record.title} has no content to copy: ${folder}/ is empty.`);
    } else if (record.type === 'docs') {
      mkdirSync(starterDir, { recursive: true });
      skipped = topEntries(record.root);
      if (typeof markdown === 'string' && markdown.trim()) {
        writeFileSync(join(starterDir, 'doc.md'), markdown.endsWith('\n') ? markdown : `${markdown}\n`);
        copied.push('doc.md');
      } else notes.push(`The doc could not be exported as Markdown, so ${folder}/ is empty: write ${folder}/doc.md yourself, or leave the template without a starter.`);
    } else {
      skipped = topEntries(record.root);
      notes.push(`A ${record.type} artifact takes no starter: its content was not copied, and the template works through its SKILL.md alone.`);
    }
    for (const base of bases) {
      if (base === record.type || !STARTER_BASES.includes(base)) continue;
      mkdirSync(join(dir, ...starterFolderOf({ base: bases }, base).split('/')), { recursive: true });
    }
    notes.push('Write SKILL.md: the flow, the style and the choices that made this artifact work, not its format (the base type\'s instructions say that).');
    const check = checkType(dir, { ...o, workspace: scope === 'project' ? project : o.workspace });
    return {
      id, uid, scope, dir,
      files: [...written, ...copied.map((f) => `${folder}/${f}`)].sort(),
      check,
      prompt: templatePrompt(name, id, dir, bases, { from: 'artifact', artifact: `"${record.title}" (${record.id})` }),
      skipped,
      notes,
    };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/** An artifact folder's top entries, as `skipped` lists them (folders end with `/`; dot files are left out). */
function topEntries(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.'))
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .sort();
  } catch {
    return [];
  }
}

/** Copies an artifact's content into `to`: plain files only, no dot files, nothing of {@link NOT_STARTER}, used pictures. */
function copyArtifactContent(root: string, to: string): { copied: string[]; skipped: string[] } {
  const copied: string[] = [];
  const skipped: string[] = [];
  const used = new Set<string>();
  mkdirSync(to, { recursive: true });
  const walk = (folder: string): void => {
    for (const name of readdirSync(folder).sort()) {
      const full = join(folder, name);
      const rel = relative(root, full).split(sep).join('/');
      if (name.startsWith('.')) continue;
      const st = lstatSync(full);
      if (folder === root && NOT_STARTER.has(name)) {
        if (name !== '_blobs') skipped.push(st.isDirectory() ? `${rel}/` : rel);
        continue;
      }
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) {
        const target = join(to, ...rel.split('/'));
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(full, target);
        copied.push(rel);
        if (TEXT_FILE.test(name)) for (const m of readFileSync(full, 'utf8').matchAll(BLOB_REF)) used.add(m[1]!);
      } else skipped.push(rel);
    }
  };
  walk(root);
  // The uploads its files name (a deck's pictures, `/_blob/<id>`), by file name with or without its extension.
  const blobs = join(root, '_blobs');
  let all: string[] = [];
  try {
    all = readdirSync(blobs).filter((n) => !n.startsWith('.') && lstatSync(join(blobs, n)).isFile());
  } catch {
    all = [];
  }
  for (const name of all.sort()) {
    const stem = name.replace(/\.[^.]+$/, '');
    if (used.has(name) || used.has(stem)) {
      mkdirSync(join(to, '_blobs'), { recursive: true });
      copyFileSync(join(blobs, name), join(to, '_blobs', name));
      copied.push(`_blobs/${name}`);
    } else skipped.push(`_blobs/${name}`);
  }
  return { copied, skipped };
}

// ---- types from-skill <folder> --base <type> -----------------------------------------------------------------------

/** What goes before an agent skill's instructions in the template made from it. */
export function skillPreface(bases: string[]): string {
  const base = bases.join(' or ');
  return [
    '## Where the output goes',
    '',
    `Everything you produce goes into this ${base} artifact, written as the ${base} instructions given with these say. Where the instructions below say to write a file, print the result or save it to a folder, put it into this artifact instead; do not make files elsewhere. Where they name a script or a tool that is not here, do that step yourself, or skip it and say so.`,
    '',
  ].join('\n');
}

/** Files of a skill folder that a template keeps: its instructions and references, as text, never a program. */
const KEPT_TEXT = /\.(md|markdown|txt|json|csv|ya?ml)$/i;

/**
 * `types from-skill <folder> --base <type>`: an agent skill made into a template. Its `SKILL.md` (the frontmatter's
 * name made the template's id, a paragraph on where the output goes put first), its `reference/` text files and its
 * other Markdown files are copied; scripts and everything else stay behind (`skipped`).
 */
export function templateFromSkill(folder: string, args: { id: unknown; scope?: unknown; name?: unknown; project?: unknown; base: unknown }, o: Options): TypesFromResponse {
  const source = resolve(folder);
  let skill: string;
  try {
    skill = readFileSync(join(source, 'SKILL.md'), 'utf8');
  } catch {
    throw new OpenArtifactsError('not_found', `${source} has no SKILL.md: give the folder of an agent skill.`);
  }
  const bases = basesOf(args.base);
  const id = checkNewTypeId(args.id);
  const scope = scopeOf(args.scope);
  const fm = readFrontmatter(skill);
  const name = nameOf(args.name, id);
  const description = (fm.description || `${name}: a template for ${bases.join(' or ')} artifacts, made from the skill ${basename(source)}.`).replace(/\s+/g, ' ').trim().slice(0, 1000);
  const body = skill.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').replace(/^\s+/, '');
  const project = typeof args.project === 'string' && args.project ? resolve(args.project) : (o.workspace ?? null);
  const dir = makeFolder(authoringRoot(o.settings, scope, project), id);
  const uid = randomUUID();
  try {
    const written = writeAll(dir, {
      'artifact-type.json': `${JSON.stringify(templateManifest({ id, uid, name, bases, description }), null, 2)}\n`,
      'SKILL.md': `${frontmatter(id, description)}\n${skillPreface(bases)}\n${body}`,
    });
    const copied: string[] = [];
    const skipped: string[] = [];
    const walk = (from: string): void => {
      for (const entry of readdirSync(from).sort()) {
        const full = join(from, entry);
        const rel = relative(source, full).split(sep).join('/');
        if (entry.startsWith('.') || entry === 'node_modules') {
          skipped.push(lstatSync(full).isDirectory() ? `${rel}/` : rel);
          continue;
        }
        const st = lstatSync(full);
        if (st.isDirectory()) {
          walk(full);
          continue;
        }
        if (rel === 'SKILL.md') continue;
        const lower = entry.toLowerCase();
        const keep =
          st.isFile() &&
          !PROGRAM_EXTENSIONS.some((ext) => lower.endsWith(ext)) &&
          (rel.startsWith('reference/') ? KEPT_TEXT.test(entry) : /\.(md|markdown)$/i.test(entry)) &&
          !rel.startsWith('scripts/') &&
          !rel.startsWith('bin/');
        if (!keep) {
          skipped.push(rel);
          continue;
        }
        const target = join(dir, ...rel.split('/'));
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(full, target);
        copied.push(rel);
      }
    };
    walk(source);
    for (const base of bases) if (STARTER_BASES.includes(base)) mkdirSync(join(dir, ...starterFolderOf({ base: bases }, base).split('/')), { recursive: true });
    const notes = [
      ...(skipped.length ? [`${skipped.length} file${skipped.length === 1 ? ' was' : 's were'} not copied (scripts and other files a template does not run): their steps are the agent's to do, or to leave out. SKILL.md should say so where it names them.`] : []),
      'Read SKILL.md through: what it says to save or print now goes into the artifact (the paragraph at its top says so).',
    ];
    const check = checkType(dir, { ...o, workspace: scope === 'project' ? project : o.workspace });
    return { id, uid, scope, dir, files: [...written, ...copied].sort(), check, prompt: templatePrompt(name, id, dir, bases, { from: 'skill', skill: source }), skipped, notes, source };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
