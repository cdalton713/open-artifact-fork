#!/usr/bin/env node
/**
 * Signs the official template list, so that a computer installs and updates official templates only from what a
 * maintainer signed (protocol `marketplace-signature.ts`; docs/references/official-templates.md says when to do what).
 *
 *   node scripts/sign-templates.mjs keygen <id>                 a key in this Mac's Secure Enclave (asks for Touch ID at each use)
 *   node scripts/sign-templates.mjs keygen <id> --recovery <file>   an Ed25519 key in a file under a passphrase, to keep offline
 *   node scripts/sign-templates.mjs sign [--repo <dir>] [--commit <commit>] [--key <id> | --key-file <file> --key <id>]
 *        [--withdraw <slug>@<version> --reason <text> [--reason <lang>=<text>]... [--url <https url>]]
 *        [--restore <slug>@<version>]
 *   node scripts/sign-templates.mjs check [--repo <dir> | --published] [--keys <file>]
 *
 * `--repo` is a clone of the templates repository (default: ../open-artifacts-templates beside this one). `sign` shows
 * what changed since the last signed list (the one with the highest number ever, not the one that happens to be in the
 * folder), with every address, command and origin that is new and every changed word of the list itself, asks, and
 * writes `marketplace.signed.json` there; committing and pushing it is left to you. It signs only a lock that is, word
 * for word, what the commit's files make: a computer then reads what was shown. `check` says whether the signed list in
 * a clone (`--published`: in the one on GitHub) holds with the keys this version knows, and whether it is behind.
 *
 * Whoever can push to that repository writes what this reads. So every text of it is printed without control characters
 * and whole, and nothing is left out without a line that says so.
 *
 * What `keygen` makes is kept in `~/.open-artifacts-release/template-keys/` (OPEN_ARTIFACTS_SIGNING_KEYS elsewhere):
 * `<id>.json`, the public key as OFFICIAL_KEYS takes it, and `<id>.enclave`, which only this Mac's chip can use. The
 * last list signed here is kept beside them (`last-signed.json`), for a repository whose history was rewritten.
 */
import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as signWith } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  MARKETPLACE_FILE,
  MARKETPLACE_LOCK_FILE,
  OFFICIAL_KEYS,
  OFFICIAL_MARKETPLACE,
  SIGNED_LIST_CONTEXT,
  SIGNED_LIST_FILE,
  SIGNED_LIST_LIMITS,
  parseSignedPayload,
  starterFolderOf,
  templateBases,
} from '../packages/protocol/src/index.ts';
import { instructionSteps, isInstructionFile, newSteps } from '../packages/daemon/src/instruction-steps.ts';
import { declaredCapabilities, entryWhere, lockEntryOf, parseIndex, parseLock } from '../packages/daemon/src/marketplaces.ts';
import { checkSignedList, listDigest, signatureHolds } from '../packages/daemon/src/official-list.ts';
import { listingDigest } from '../packages/daemon/src/type-changes.ts';

const here = dirname(fileURLToPath(import.meta.url));
const REPO = OFFICIAL_MARKETPLACE.source.repo;
const KEYS_DIR = process.env.OPEN_ARTIFACTS_SIGNING_KEYS || join(homedir(), '.open-artifacts-release', 'template-keys');
const PASSPHRASE_MIN = 20;
/** Beside the keys: the last list signed on this computer. */
const LAST_SIGNED = 'last-signed.json';

class Refused extends Error {}
const refuse = (message) => {
  throw new Refused(message);
};
/** Someone else's words on one line: no escapes, line breaks, or marks that turn the direction of a text around. */
const plain = (text) => String(text).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => `\\u${c.codePointAt(0).toString(16).padStart(4, '0')}`);
const say = (text = '') => process.stdout.write(`${text}\n`);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// ---- the repository ---------------------------------------------------------------------------------------------------

/** Runs git in `repo`; null when it fails and `optional`. */
function git(repo, args, { optional = false } = {}) {
  const r = spawnSync('git', ['-C', repo, ...args], { maxBuffer: 256 * 1024 * 1024, encoding: 'utf8' });
  if (r.status === 0) return r.stdout.trimEnd();
  if (optional) return null;
  refuse(`git ${args.join(' ')}: ${String(r.stderr || r.error?.message).trim()}`);
}

/** Files as they were read, by `<repo>\0<commit>:<path>`: a commit never changes. */
const blobs = new Map();

/** Reads many files of commits with one git process, for {@link fileAt}. `names` are `<commit>:<path>`. */
function readBlobs(repo, names) {
  const wanted = names.filter((name) => !blobs.has(`${repo}\0${name}`));
  if (!wanted.length) return;
  if (wanted.some((name) => /[\n\0]/.test(name))) refuse('a file has a line break in its name');
  const r = spawnSync('git', ['-C', repo, 'cat-file', '--batch'], { input: `${wanted.join('\n')}\n`, maxBuffer: 1024 * 1024 * 1024 });
  if (r.status !== 0) refuse(`git cat-file: ${String(r.stderr || r.error?.message).trim()}`);
  let at = 0;
  for (const name of wanted) {
    const end = r.stdout.indexOf(10, at);
    const [, kind, size] = /^\S+ (\w+) (\d+)$/.exec(r.stdout.toString('utf8', at, end)) ?? [];
    at = end + 1;
    if (kind) {
      blobs.set(`${repo}\0${name}`, kind === 'blob' ? r.stdout.subarray(at, at + Number(size)) : null);
      at += Number(size) + 1;
    } else blobs.set(`${repo}\0${name}`, null);
  }
}

/** A file at a commit, or null when it is not there. */
function fileAt(repo, commit, path) {
  readBlobs(repo, [`${commit}:${path}`]);
  return blobs.get(`${repo}\0${commit}:${path}`);
}

function jsonAt(repo, commit, path) {
  const bytes = fileAt(repo, commit, path);
  if (bytes === null) refuse(`${path} is not in the commit ${commit.slice(0, 12)}`);
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    refuse(`${path} at ${commit.slice(0, 12)} is not JSON: ${error.message}`);
  }
}

/** The commits that changed `path`, newest first: on every side of a merge, also one the merge did not keep. */
const historyOf = (repo, path) => (git(repo, ['log', '--full-history', '--format=%H', '--', path], { optional: true }) ?? '').split('\n').filter(Boolean);

const folderOf = (entry) => entryWhere(entry.ref).folder;

/** The JSON of a value with its keys in order, to compare two by. */
const canonical = (value) =>
  JSON.stringify(value, (_key, item) => (item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item));

/** Runs one of the daemon's own readers; what it throws is said, not its stack. */
function reading(work) {
  try {
    return work();
  } catch (error) {
    refuse(error instanceof Refused ? error.message : plain(error.message));
  }
}

/**
 * The list at `commit` as a computer reads it: through the daemon's own readers of an index and a lock, each template a
 * folder of the repository itself, in the lock once, and every file with the sha256 the lock says.
 */
function listAt(repo, commit) {
  if (git(repo, ['cat-file', '-e', `${commit}^{commit}`], { optional: true }) === null) refuse(`the commit ${commit.slice(0, 12)} of an earlier signed list is not in this clone: it is a shallow one (git fetch --unshallow), or the repository's history was rewritten. Find out which before you sign`);
  const index = jsonAt(repo, commit, MARKETPLACE_FILE);
  const lock = jsonAt(repo, commit, MARKETPLACE_LOCK_FILE);
  const listed = reading(() => parseIndex(fileAt(repo, commit, MARKETPLACE_FILE), MARKETPLACE_FILE));
  const locked = reading(() => parseLock(fileAt(repo, commit, MARKETPLACE_LOCK_FILE), listed.index.name, MARKETPLACE_LOCK_FILE));
  const notes = [...listed.notes, ...locked.notes];
  if (notes.length) refuse(`a computer would leave part of the list out:\n  ${notes.map(plain).join('\n  ')}`);
  const refs = listed.index.entries;
  // What is read must be what is written: a source with a space in front of it is another one to some readers.
  if (canonical(refs) !== canonical(index.entries)) refuse(`the entries of ${MARKETPLACE_FILE} are not in their plain form ({ "source": "./types/<slug>" })`);
  for (const ref of refs) {
    const where = reading(() => entryWhere(ref));
    if (where.kind !== 'folder' || ref.ref || ref.source !== `./${where.folder}`) refuse(`${plain(JSON.stringify(ref))}: the official list holds only templates in its own folders, written as ./<folder>`);
  }
  const entries = refs.map((ref) => locked.lock.entries.find((e) => e.ref.source === ref.source) ?? refuse(`${plain(ref.source)} is not in ${MARKETPLACE_LOCK_FILE} with its files: run open-artifacts marketplace build`));
  if (locked.lock.entries.length !== entries.length) refuse(`${MARKETPLACE_LOCK_FILE} has ${locked.lock.entries.length} entries and ${MARKETPLACE_FILE} ${entries.length}: run open-artifacts marketplace build`);
  for (const [what, of] of [['source', (e) => e.ref.source.toLowerCase()], ['slug', (e) => e.slug], ['uid', (e) => e.uid]]) {
    const twice = entries.find((e, i) => entries.findIndex((other) => of(other) === of(e)) !== i);
    if (twice) refuse(`two entries have the ${what} ${plain(of(twice))}`);
  }
  readBlobs(repo, entries.flatMap((e) => (e.files ?? []).map((f) => `${commit}:${folderOf(e)}/${f.path}`)));
  for (const entry of entries) {
    if (!entry.digest || !entry.files?.length) refuse(`${plain(entry.ref.source)} is not in ${MARKETPLACE_LOCK_FILE} with its files: run open-artifacts marketplace build`);
    for (const file of entry.files) {
      const path = `${folderOf(entry)}/${file.path}`;
      const bytes = fileAt(repo, commit, path);
      if (bytes === null) refuse(`${plain(path)} is in ${MARKETPLACE_LOCK_FILE} and not in the commit`);
      if (sha256(bytes) !== file.sha256) refuse(`${plain(path)} is not the file ${MARKETPLACE_LOCK_FILE} names: run open-artifacts marketplace build`);
    }
    if (listingDigest(entry.files) !== entry.digest) refuse(`${plain(entry.slug)}: its digest in ${MARKETPLACE_LOCK_FILE} is not that of its files`);
  }
  if (!entries.length) refuse('the list has no templates');
  return { index, lock, entries };
}

/**
 * Refuses a lock that is not what the commit's files make. A computer shows and gives agents the lock's own words (when
 * to use a template, what it asks for), so words that are only in the lock are words nobody reviewed with the files.
 */
function assertBuilt(repo, commit, list) {
  list.entries.forEach((entry, i) => {
    const at = `${commit}:${folderOf(entry)}/`;
    const manifest = JSON.parse(fileAt(repo, commit, `${folderOf(entry)}/artifact-type.json`)?.toString('utf8') ?? refuse(`${plain(entry.slug)} has no artifact-type.json`));
    const html = entry.files.some((f) => f.path === 'index.html') ? blobs.get(`${repo}\0${at}index.html`) : null;
    const built = reading(() => lockEntryOf(entry.ref, manifest, { capabilities: declaredCapabilities(html), paths: entry.files.map((f) => f.path), files: entry.files, digest: entry.digest }));
    const written = list.lock.entries.find((e) => e?.ref?.source === entry.ref.source);
    const other = [...new Set([...Object.keys(built), ...Object.keys(written)])].filter((key) => canonical(built[key]) !== canonical(written[key]));
    if (other.length) refuse(`${plain(entry.slug)}: ${other.map(plain).join(', ')} in ${MARKETPLACE_LOCK_FILE} ${other.length === 1 ? 'is' : 'are'} not what its files say: run open-artifacts marketplace build (entry ${i + 1})`);
  });
  const extra = Object.keys(list.lock).filter((key) => !['schema', 'name', 'entries'].includes(key));
  if (extra.length) refuse(`${MARKETPLACE_LOCK_FILE} has fields that no build writes: ${extra.map(plain).join(', ')}`);
}

/**
 * The signed list with the highest number that one of `keys` ever signed: in the folder, in the repository's history, or
 * signed on this computer. Whoever puts an older one back would else have its withdrawals forgotten by the next.
 */
function newestSigned(repo, keys) {
  const found = [];
  const take = (from, work) => {
    try {
      const signed = work();
      if (signed) found.push({ ...signed, from });
    } catch {
      // Signed with a key that was retired since, or broken for a while.
    }
  };
  const inFolder = signedAt(repo, null, keys);
  if (inFolder) found.push({ ...inFolder, from: 'folder' });
  const commits = historyOf(repo, SIGNED_LIST_FILE);
  readBlobs(repo, commits.map((commit) => `${commit}:${SIGNED_LIST_FILE}`));
  for (const commit of commits) take(commit, () => signedAt(repo, commit, keys));
  take('here', () => checkSignedList(JSON.parse(readFileSync(join(KEYS_DIR, LAST_SIGNED), 'utf8')), keys));
  const newest = found.reduce((a, b) => (!a || b.payload.sequence > a.payload.sequence ? b : a), null);
  return { newest, inFolder };
}

/** The signed file at `commit` (or in the folder, for null): its payload, once one of `keys` signed it; null for none. */
function signedAt(repo, commit, keys) {
  const path = join(repo, SIGNED_LIST_FILE);
  const bytes = commit ? fileAt(repo, commit, SIGNED_LIST_FILE) : existsSync(path) ? readFileSync(path) : null;
  if (bytes === null) return null;
  let value;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    refuse(`${SIGNED_LIST_FILE} is not JSON: ${error.message}`);
  }
  try {
    return checkSignedList(value, keys);
  } catch (error) {
    refuse(`${SIGNED_LIST_FILE}: ${plain(error.message)}`);
  }
}

// ---- keys -------------------------------------------------------------------------------------------------------------

const publicFile = (id) => join(KEYS_DIR, `${id}.json`);
const enclaveFile = (id) => join(KEYS_DIR, `${id}.enclave`);
const keyId = (id) => (typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id) ? id : refuse('name the key: lower-case letters, digits and dashes, for example touchid-2027'));

function readKeys(file) {
  const value = JSON.parse(readFileSync(file, 'utf8'));
  return Array.isArray(value) ? value : [value];
}

/** The public keys of all that `keygen` made on this computer. */
const ownKeys = () => (existsSync(KEYS_DIR) ? readdirSync(KEYS_DIR).filter((name) => name.endsWith('.json') && name !== LAST_SIGNED).flatMap((name) => readKeys(join(KEYS_DIR, name))) : []);

/** Runs secure-enclave.swift, compiled now and thrown away: a program left in a folder could be another by next time. */
function enclave(args, input) {
  if (process.platform !== 'darwin') refuse('a Secure Enclave key needs the Mac it was made on; use --key-file with the recovery key');
  const dir = mkdtempSync(join(tmpdir(), 'oa-enclave-'));
  try {
    const tool = join(dir, 'secure-enclave');
    const built = spawnSync('xcrun', ['swiftc', '-O', '-o', tool, join(here, 'secure-enclave.swift')], { encoding: 'utf8' });
    if (built.status !== 0) refuse(`swiftc: ${(built.stderr || built.error?.message || '').trim()} (xcode-select --install puts it in)`);
    const r = spawnSync(tool, args, { encoding: 'utf8', input: input ?? '', stdio: ['pipe', 'pipe', 'pipe'] });
    if (r.status !== 0) refuse((r.stderr || r.error?.message || 'the Secure Enclave did not answer').trim());
    return r.stdout.trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A line typed in the terminal; `hidden` shows nothing of it. */
async function ask(question, { hidden = false } = {}) {
  if (!process.stdin.isTTY) refuse('this asks you something: run it in a terminal');
  process.stdout.write(question);
  const output = hidden ? new Writable({ write: (_chunk, _enc, done) => done() }) : process.stdout;
  const lines = createInterface({ input: process.stdin, output, terminal: true });
  try {
    return await lines.question('');
  } finally {
    lines.close();
    if (hidden) say();
  }
}

/** How `id` signs: from its file, or in the Secure Enclave. Its public key is checked against every signature made. */
async function signerOf({ key: id, 'key-file': file }) {
  if (file) {
    const pem = readFileSync(resolve(file), 'utf8');
    const encrypted = pem.includes('ENCRYPTED');
    const passphrase = encrypted ? await ask(`Passphrase of ${file}: `, { hidden: true }) : undefined;
    if (!encrypted) say(`${file} is not under a passphrase: whoever has the file can sign.`);
    const secret = createPrivateKey({ key: pem, ...(encrypted ? { passphrase } : {}) });
    if (secret.asymmetricKeyType !== 'ed25519') refuse(`${file} is not an Ed25519 key`);
    const key = { id: keyId(id), alg: 'ed25519', publicKey: createPublicKey(secret).export({ format: 'der', type: 'spki' }).toString('base64') };
    return { key, sign: (text) => signWith(null, Buffer.from(text), secret).toString('base64') };
  }
  keyId(id);
  if (!existsSync(publicFile(id)) || !existsSync(enclaveFile(id))) refuse(`no key ${id} in ${KEYS_DIR}: make one with keygen ${id}`);
  const [key] = readKeys(publicFile(id));
  return { key, sign: (text, why) => enclave(['sign', enclaveFile(id), why], text) };
}

async function keygen(id, { recovery }) {
  keyId(id);
  if (existsSync(publicFile(id))) refuse(`${publicFile(id)} exists: a key keeps its name, so take another`);
  let key;
  if (recovery) {
    const file = resolve(recovery);
    if (existsSync(file)) refuse(`${file} exists`);
    say(`An Ed25519 key for the day the Mac's key is lost. Keep the file and its passphrase apart, and both off this computer.`);
    const passphrase = await ask(`Passphrase (at least ${PASSPHRASE_MIN} characters): `, { hidden: true });
    if (passphrase.length < PASSPHRASE_MIN) refuse(`the passphrase has ${passphrase.length} characters; it needs ${PASSPHRASE_MIN}`);
    if ((await ask('The same again: ', { hidden: true })) !== passphrase) refuse('they are not the same');
    const pair = generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase } });
    writeFileSync(file, pair.privateKey, { mode: 0o600, flag: 'wx' });
    key = { id, alg: 'ed25519', publicKey: pair.publicKey.toString('base64') };
    say(`Wrote ${file}.`);
  } else {
    mkdirSync(KEYS_DIR, { recursive: true, mode: 0o700 });
    key = { id, alg: 'p256', publicKey: enclave(['create', enclaveFile(id)]) };
    say(`Made ${id} in this Mac's Secure Enclave. It cannot be copied: make a recovery key too (keygen <id> --recovery <file>).`);
  }
  mkdirSync(KEYS_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(publicFile(id), `${JSON.stringify(key, null, 2)}\n`, { flag: 'wx' });
  say(`\nIts public key, for OFFICIAL_KEYS in packages/protocol/src/marketplace-signature.ts:\n\n  ${JSON.stringify(key)}\n`);
  say('Sign the list and publish it before a release has this key in OFFICIAL_KEYS: from then on an unsigned list is refused.');
}

// ---- what changed -----------------------------------------------------------------------------------------------------

/** What the instructions of an entry send an agent to, read at `commit`, and its files. */
function stepsAt(repo, commit, entry) {
  const at = `${folderOf(entry)}/`;
  const manifest = JSON.parse(fileAt(repo, commit, `${at}artifact-type.json`).toString('utf8'));
  const files = entry.files.map((f) => ({ path: f.path, sha256: f.sha256, ...(isInstructionFile(f.path, manifest.skill) ? { text: fileAt(repo, commit, at + f.path).toString('utf8') } : {}) }));
  return { files, steps: instructionSteps(files, manifest, templateBases(manifest).map((base) => starterFolderOf(manifest, base))) };
}

/** Of the index: its entries are the templates. */
const INDEX_APART = new Set(['schema', 'entries']);
/** Fields of a lock's entry that are told in their own lines. */
const TOLD_APART = new Set(['ref', 'slug', 'version', 'files', 'digest', 'network', 'capabilities']);

/** Every text, number and mark in a value, by where it is: `i18n.zh-CN.name`. */
function leaves(value, at = '', out = new Map()) {
  if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) leaves(item, at ? `${at}.${key}` : key, out);
  else if (value !== undefined) out.set(at, String(value));
  return out;
}

/** Prints the words of `after` that `before` does not have in the same place, and which are gone. */
function showWords(before, after, indent) {
  const was = leaves(before);
  const now = leaves(after);
  for (const [at, text] of now) if (was.get(at) !== text) say(`${indent}${plain(at)}: ${plain(text)}`);
  const gone = [...was.keys()].filter((at) => !now.has(at));
  if (gone.length) say(`${indent}gone: ${gone.map(plain).join(', ')}`);
}

const without = (value, keys) => Object.fromEntries(Object.entries(value ?? {}).filter(([key]) => !keys.has(key)));

/** Prints what a computer that has `before` gets with `after`. Answers how many templates changed. */
function showChanges(repo, before, after) {
  let changed = 0;
  for (const entry of after.list.entries) {
    const old = before?.list.entries.find((e) => e.uid === entry.uid);
    if (old && canonical(old) === canonical(entry)) continue;
    changed++;
    say(`  ${old ? `${plain(entry.slug)} ${plain(old.version)} -> ${plain(entry.version)}` : `${plain(entry.slug)} ${plain(entry.version)} (new)`}`);
    if (old && old.slug !== entry.slug) say(`    it was called ${plain(old.slug)}`);
    if (old?.version === entry.version && old.digest !== entry.digest) say('    the same number for other files: raise "version", or people cannot tell them apart');
    const was = new Map((old?.files ?? []).map((f) => [f.path, f.sha256]));
    const files = entry.files.filter((f) => was.get(f.path) !== f.sha256).map((f) => f.path);
    const gone = [...was.keys()].filter((path) => !entry.files.some((f) => f.path === path));
    if (old) say(`    files: ${[...files, ...gone.map((path) => `${path} (gone)`)].map(plain).join(', ') || 'the same'}`);
    // The words cards and agents get from the list itself, with nothing installed.
    if (old) showWords(without(old, TOLD_APART), without(entry, TOLD_APART), '    ');
    else {
      showWords({}, { name: entry.name, description: entry.description, when: entry.when, templates: entry.templates.map((t) => t.prompt) }, '    ');
      say(`    its other words, languages and questions: ${plain(entry.ref.source)}/artifact-type.json`);
    }
    const asks = [...entry.network, ...entry.capabilities].filter((x) => ![...(old?.network ?? []), ...(old?.capabilities ?? [])].includes(x));
    if (asks.length) say(`    NEW, it asks for: ${asks.map(plain).join(', ')}`);
    const now = stepsAt(repo, after.commit, entry);
    const added = old ? newSteps(stepsAt(repo, before.commit, old), now) : now.steps;
    for (const [what, list] of Object.entries(added)) {
      if (list.length) say(`    NEW ${what} in its instructions:\n${list.map((x) => `      ${plain(x)}`).join('\n')}`);
    }
  }
  for (const old of before?.list.entries ?? []) {
    if (after.list.entries.some((e) => e.uid === old.uid)) continue;
    changed++;
    say(`  ${plain(old.slug)} ${plain(old.version)} is not listed any more (copies that are installed stay, unless their version is withdrawn)`);
  }
  if (before) showWords(without(before.list.index, INDEX_APART), without(after.list.index, INDEX_APART), '  the list: ');
  if (!changed) say('  no template changed');
  return changed;
}

/** The versions `<slug>@<version>` was ever listed as: one for each set of files that carried the number. */
function versionsOf(repo, name) {
  const at = name.lastIndexOf('@');
  const [slug, version] = at > 0 ? [name.slice(0, at), name.slice(at + 1)] : [];
  if (!slug || !version) refuse(`${name}: write it as <slug>@<version>`);
  const found = new Map();
  const commits = historyOf(repo, MARKETPLACE_LOCK_FILE);
  readBlobs(repo, commits.map((commit) => `${commit}:${MARKETPLACE_LOCK_FILE}`));
  for (const commit of commits) {
    const bytes = fileAt(repo, commit, MARKETPLACE_LOCK_FILE);
    let entries = [];
    try {
      entries = JSON.parse(bytes?.toString('utf8') ?? '{}').entries ?? [];
    } catch {
      // A lock that was broken for a while.
    }
    for (const e of entries) if (e.slug === slug && e.version === version && e.digest) found.set(e.digest, { uid: e.uid, slug, version, digest: e.digest });
  }
  if (!found.size) refuse(`${name} is in no ${MARKETPLACE_LOCK_FILE} of this repository's history (a shallow clone has none: git fetch --unshallow)`);
  return [...found.values()];
}

/** `--reason text --reason zh-CN=text`: the English one, and those in other languages. */
function reasonsOf(given) {
  const reasons = {};
  let reason = null;
  for (const text of given ?? []) {
    const m = /^([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)=([\s\S]+)$/.exec(text);
    const words = (m ? m[2] : text).trim();
    if (words.length > SIGNED_LIST_LIMITS.reason) refuse(`a reason has at most ${SIGNED_LIST_LIMITS.reason} characters`);
    if (m && m[1].toLowerCase() !== 'en') reasons[m[1]] = words;
    else reason = words;
  }
  if (!reason) refuse('--reason <text>: say in English what is wrong with it and what someone who used it does now (--reason zh-CN=<text> says it in another language)');
  return { reason, ...(Object.keys(reasons).length ? { reasons } : {}) };
}

// ---- the commands -----------------------------------------------------------------------------------------------------

async function sign(o) {
  const repo = resolve(o.repo ?? join(here, '..', '..', 'open-artifacts-templates'));
  if (git(repo, ['rev-parse', '--git-dir'], { optional: true }) === null) refuse(`${repo} is not a clone of ${REPO} (--repo <dir>)`);
  const commit = git(repo, ['rev-parse', '--verify', `${o.commit ?? 'HEAD'}^{commit}`]);
  const dirty = git(repo, ['status', '--porcelain', '--', MARKETPLACE_FILE, MARKETPLACE_LOCK_FILE, 'types']);
  if (dirty && !o.commit) refuse(`there are changes that are not committed, and only commits are signed:\n${dirty.split('\n').map(plain).join('\n')}`);
  const signer = await signerOf(o);
  // The last list may be signed with a key no release knows yet: one of those made here.
  const keys = [...OFFICIAL_KEYS, ...ownKeys(), signer.key];
  const { newest: last, inFolder } = newestSigned(repo, keys);
  const now = new Date().toISOString();
  const list = listAt(repo, commit);
  assertBuilt(repo, commit, list);
  const before = last ? { commit: last.payload.commit, list: listAt(repo, last.payload.commit) } : null;

  let withdrawn = last?.payload.withdrawn ?? [];
  const fresh = [];
  if (o.withdraw?.length) {
    const words = reasonsOf(o.reason);
    if (o.url && !/^https:\/\//.test(o.url)) refuse('--url is an https address');
    for (const w of o.withdraw.flatMap((name) => versionsOf(repo, name))) fresh.push({ ...w, at: now, ...words, ...(o.url ? { url: o.url } : {}) });
    withdrawn = [...withdrawn.filter((w) => !fresh.some((f) => f.digest === w.digest)), ...fresh];
  } else if (o.reason?.length || o.url) refuse('--reason and --url go with --withdraw <slug>@<version>');
  const restored = [];
  for (const name of o.restore ?? []) {
    const back = withdrawn.filter((w) => `${w.slug}@${w.version}` === name);
    if (!back.length) refuse(`${name} is not withdrawn`);
    restored.push(...back);
    withdrawn = withdrawn.filter((w) => !back.includes(w));
  }
  const listed = list.entries.filter((e) => withdrawn.some((w) => w.uid === e.uid && w.digest === e.digest));
  if (listed.length) refuse(`${listed.map((e) => `${plain(e.slug)} ${plain(e.version)}`).join(', ')} is withdrawn and still in the list: put a safe version in its place, or take it out of ${MARKETPLACE_FILE}, commit, and sign again`);

  const sequence = (last?.payload.sequence ?? 0) + 1;
  const payload = JSON.stringify({
    schema: 1,
    marketplace: OFFICIAL_MARKETPLACE.name,
    repo: REPO,
    sequence,
    signedAt: now,
    commit,
    index: listDigest(list.index),
    lock: listDigest(list.lock),
    withdrawn,
  });
  parseSignedPayload(payload);

  say(`List ${sequence} of ${REPO} at ${commit.slice(0, 12)} (${plain(git(repo, ['log', '-1', '--format=%s', commit]))})`);
  if (last && last.payload.sequence !== inFolder?.payload.sequence) {
    say(`\nLOOK INTO THIS: the folder has ${inFolder ? `list ${inFolder.payload.sequence}` : 'no signed list'}, and list ${last.payload.sequence} was signed after it (${last.from === 'here' ? 'on this computer; it is not in the repository' : `it was at ${last.from.slice(0, 12)}`}). Someone may have put an old one back. This goes on from list ${last.payload.sequence}.`);
  }
  say(before ? `\nSince list ${last.payload.sequence}, signed ${last.payload.signedAt} at ${before.commit.slice(0, 12)}:` : '\nThe first signed list. Every template in it:');
  const changed = showChanges(repo, before, { commit, list });
  if (before && before.commit !== commit) say(`\n  Read the changes themselves: git -C ${repo} diff ${before.commit.slice(0, 12)} ${commit.slice(0, 12)} -- types`);
  const kept = withdrawn.filter((w) => !fresh.includes(w));
  if (kept.length) say(`\n  Still withdrawn: ${kept.map((w) => `${plain(w.slug)} ${plain(w.version)}`).join(', ')}`);
  for (const w of fresh) say(`\n  WITHDRAWN: ${plain(w.slug)} ${plain(w.version)} (${w.digest.slice(0, 12)})\n    ${w.reason}${Object.entries(w.reasons ?? {}).map(([lang, text]) => `\n    ${lang}: ${text}`).join('')}`);
  for (const w of restored) say(`\n  NOT WITHDRAWN ANY MORE: ${plain(w.slug)} ${plain(w.version)} (${w.digest.slice(0, 12)})`);
  if (before && !changed && !fresh.length && !restored.length && before.commit === commit && inFolder?.payload.sequence === last.payload.sequence) refuse('nothing to sign: this commit is signed');
  if (!o.yes && (await ask('\nIs all of this what you mean to give everyone? Type yes: ')).trim() !== 'yes') refuse('not signed');

  const sig = signer.sign(SIGNED_LIST_CONTEXT + payload, `sign list ${sequence} of the official templates`);
  if (!signatureHolds(signer.key, payload, sig)) refuse(`the signature is not one of the key ${signer.key.id}`);
  const file = join(repo, SIGNED_LIST_FILE);
  const text = `${JSON.stringify({ schema: 1, payload, signatures: [{ key: signer.key.id, sig }] }, null, 2)}\n`;
  writeFileSync(file, text);
  mkdirSync(KEYS_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(join(KEYS_DIR, LAST_SIGNED), text);
  say(`\nWrote ${file}, signed with ${signer.key.id}. It counts once it is on ${REPO}'s main branch:\n`);
  say(`  git -C ${repo} add ${SIGNED_LIST_FILE} && git -C ${repo} commit -m "Sign list ${sequence}" -- ${SIGNED_LIST_FILE} && git -C ${repo} push`);
}

/** `check`: a problem is an error; a list that is behind, or no key to check with yet, is a notice. */
function check(o) {
  const notice = (text) => say(process.env.GITHUB_ACTIONS ? `::notice::${text}` : text);
  const keys = o.keys ? readKeys(resolve(o.keys)) : OFFICIAL_KEYS;
  if (!keys.length) return notice('OFFICIAL_KEYS is empty: this version takes the official list without a signature, so there is nothing to check.');
  const temp = o.published ? mkdtempSync(join(tmpdir(), 'oa-templates-')) : null;
  try {
    if (temp) git('.', ['clone', '--quiet', '--no-checkout', `https://github.com/${REPO}.git`, temp]);
    const repo = temp ?? resolve(o.repo ?? join(here, '..', '..', 'open-artifacts-templates'));
    const head = git(repo, ['rev-parse', '--verify', 'HEAD^{commit}']);
    const signed = signedAt(repo, head, keys) ?? refuse(`${SIGNED_LIST_FILE} is not there, and this version takes no list without it`);
    const { payload, key } = signed;
    if (git(repo, ['merge-base', '--is-ancestor', payload.commit, head], { optional: true }) === null) refuse(`the signed commit ${payload.commit.slice(0, 12)} is not in this branch`);
    const list = listAt(repo, payload.commit);
    if (listDigest(list.index) !== payload.index) refuse(`${MARKETPLACE_FILE} at the signed commit is not the one that was signed`);
    if (listDigest(list.lock) !== payload.lock) refuse(`${MARKETPLACE_LOCK_FILE} at the signed commit is not the one that was signed`);
    const bad = list.entries.filter((e) => payload.withdrawn.some((w) => w.uid === e.uid && w.digest === e.digest));
    if (bad.length) refuse(`${bad.map((e) => `${plain(e.slug)} ${plain(e.version)}`).join(', ')} is withdrawn and still in the list`);
    const back = new Map();
    for (const commit of historyOf(repo, SIGNED_LIST_FILE)) {
      let earlier = null;
      try {
        earlier = signedAt(repo, commit, keys);
      } catch {
        // Signed with a key that was retired since.
      }
      if (!earlier) continue;
      if (earlier.payload.sequence > payload.sequence) refuse(`list ${payload.sequence} is older than list ${earlier.payload.sequence}, which was here at ${commit.slice(0, 12)}: computers that read that one refuse this`);
      for (const w of earlier.payload.withdrawn) if (!payload.withdrawn.some((now) => now.digest === w.digest)) back.set(w.digest, `${plain(w.slug)} ${plain(w.version)}`);
    }
    say(`List ${payload.sequence} holds: signed ${payload.signedAt} with ${key}, ${list.entries.length} templates at ${payload.commit.slice(0, 12)}, ${payload.withdrawn.length} withdrawn version${payload.withdrawn.length === 1 ? '' : 's'}.`);
    const latest = jsonAt(repo, head, MARKETPLACE_LOCK_FILE);
    const waiting = (latest.entries ?? []).filter((e) => list.entries.find((s) => s.uid === e.uid)?.digest !== e.digest).map((e) => `${plain(e.slug)} ${plain(e.version)}`);
    if (back.size) notice(`Was withdrawn once and is not any more: ${[...back.values()].join(', ')}. Sign with --withdraw again if nobody meant that.`);
    if (waiting.length) notice(`Not signed yet, so nobody gets them: ${waiting.join(', ')}. Sign with node scripts/sign-templates.mjs sign in open-artifacts.`);
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    repo: { type: 'string' },
    commit: { type: 'string' },
    key: { type: 'string' },
    'key-file': { type: 'string' },
    keys: { type: 'string' },
    recovery: { type: 'string' },
    withdraw: { type: 'string', multiple: true },
    restore: { type: 'string', multiple: true },
    reason: { type: 'string', multiple: true },
    url: { type: 'string' },
    published: { type: 'boolean' },
    yes: { type: 'boolean' },
  },
});
try {
  const [command, id] = positionals;
  if (command === 'keygen') await keygen(id, values);
  else if (command === 'sign') await sign(values);
  else if (command === 'check') check(values);
  else refuse('usage: node scripts/sign-templates.mjs keygen <id> | sign --key <id> | check (see the top of this file)');
} catch (error) {
  process.stderr.write(`sign-templates: ${error instanceof Refused ? error.message : (error?.stack ?? error)}\n`);
  process.exitCode = 1;
}
