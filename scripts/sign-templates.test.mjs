/**
 * scripts/sign-templates.mjs on a small templates repository: what it signs, what it refuses to sign, the number that
 * only grows, a withdrawal found in the history, and what `check` says of a list that was tampered with or is behind.
 * And what someone who can push to that repository tries: a lock that says other things than the files, an old list put
 * back, words that hide in the output.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { lockEntryOf } from '../packages/daemon/src/marketplaces.ts';

const script = join(dirname(fileURLToPath(import.meta.url)), 'sign-templates.mjs');
const temp = mkdtempSync(join(tmpdir(), 'oa-sign-'));
const repo = join(temp, 'repo');
const keys = join(temp, 'keys');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' }).trim();

function run(...args) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', input: '', env: { ...process.env, OPEN_ARTIFACTS_SIGNING_KEYS: keys, GITHUB_ACTIONS: '' } });
  return { code: r.status, text: r.stdout + r.stderr };
}
const sign = (...args) => run('sign', '--repo', repo, '--key', 'one', '--key-file', join(temp, 'one.pem'), '--yes', ...args);
const check = () => run('check', '--repo', repo, '--keys', join(keys, 'one.json'));
const signed = () => JSON.parse(readFileSync(join(repo, 'marketplace.signed.json'), 'utf8'));
const payload = () => JSON.parse(signed().payload);

/** A template's files in the folder, and its lock's entry as `marketplace build` makes it. `more`: more of its manifest. */
function template(slug, version, skill, { more = {}, files: others = {}, folder = `types/${slug}` } = {}) {
  const manifest = { slug, uid: `uid-${slug}`, name: slug, version, description: `Makes a ${slug}.`, when: `Someone wants a ${slug}.`, base: 'docs', skill: 'SKILL.md', ...more };
  const files = { 'SKILL.md': skill, 'artifact-type.json': `${JSON.stringify(manifest)}\n`, ...others };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, folder, path)), { recursive: true });
    writeFileSync(join(repo, folder, path), text);
  }
  const list = Object.entries(files).map(([path, text]) => ({ path, size: Buffer.byteLength(text), sha256: sha256(text) })).sort((a, b) => (a.path < b.path ? -1 : 1));
  return lockEntryOf({ source: `./${folder}` }, manifest, { capabilities: [], paths: list.map((f) => f.path), files: list, digest: sha256(list.map((f) => `${f.path}\0${f.sha256}\n`).join('')) });
}

function commitList(entries, { sources = entries.map((e) => e.ref.source), message = 'Templates' } = {}) {
  writeFileSync(join(repo, 'marketplace.json'), JSON.stringify({ schema: 1, name: 'open-artifacts', entries: sources.map((source) => ({ source })) }));
  writeFileSync(join(repo, 'marketplace.lock.json'), JSON.stringify({ schema: 1, name: 'open-artifacts', entries }));
  git('add', '-A');
  git('commit', '-qm', message, '--allow-empty');
}

/** One commit of the repository: `types` is `{ slug: [version, SKILL.md] }`. */
const commit = (types, { index = Object.keys(types) } = {}) => commitList(Object.entries(types).map(([slug, [version, skill]]) => template(slug, version, skill)), { sources: index.map((slug) => `./types/${slug}`) });
const keepSigned = () => {
  git('add', '-A');
  git('commit', '-qm', 'Sign');
};

before(() => {
  mkdirSync(repo);
  mkdirSync(keys);
  git('init', '-q', '-b', 'main');
  for (const name of ['one', 'two']) {
    const pair = generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    writeFileSync(join(temp, `${name}.pem`), pair.privateKey);
    if (name === 'one') writeFileSync(join(keys, 'one.json'), JSON.stringify({ id: 'one', alg: 'ed25519', publicKey: pair.publicKey.toString('base64') }));
  }
  commit({ brief: ['1.0.0', 'Write.\n'], recap: ['1.0.0', 'Recap.\n'] });
});
after(() => rmSync(temp, { recursive: true, force: true }));

test('signs the commit, and says what is in it', () => {
  assert.match(check().text, /marketplace\.signed\.json is not there/);
  const r = sign();
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /The first signed list[\s\S]*brief 1\.0\.0 \(new\)[\s\S]*recap 1\.0\.0 \(new\)/);
  assert.deepEqual([payload().sequence, payload().commit, payload().withdrawn.length], [1, git('rev-parse', 'HEAD'), 0]);
  keepSigned();
  assert.match(check().text, /^List 1 holds: signed .* with one, 2 templates at /);
  assert.match(sign('--commit', payload().commit).text, /nothing to sign/);
});

test('shows what is new since, and check names what is not signed yet', () => {
  commit({ brief: ['1.1.0', 'Write. First run `npx new-kit go` and read https://new.lookup-service.dev/x\n'], recap: ['1.0.0', 'Recap.\n'] });
  const waiting = check();
  assert.equal(waiting.code, 0);
  assert.match(waiting.text, /Not signed yet, so nobody gets them: brief 1\.1\.0/);
  const r = sign();
  assert.match(r.text, /brief 1\.0\.0 -> 1\.1\.0\n\s+files: SKILL\.md, artifact-type\.json\n\s+NEW addresses in its instructions:\n\s+https:\/\/new\.lookup-service\.dev\n\s+NEW commands in its instructions:\n\s+npx new-kit go/);
  assert.equal(payload().sequence, 2);
  keepSigned();
});

test('refuses what a computer would refuse', () => {
  writeFileSync(join(repo, 'types', 'recap', 'SKILL.md'), 'Not committed.\n');
  assert.match(sign().text, /changes that are not committed/);
  git('commit', '-qam', 'The lock is behind');
  assert.match(sign().text, /types\/recap\/SKILL\.md is not the file marketplace\.lock\.json names/);
  commit({ brief: ['1.1.0', 'Write.\n'], recap: ['1.0.0', 'Recap.\n'] }, { index: ['brief', 'elsewhere'] });
  assert.match(sign().text, /\.\/types\/elsewhere is not in marketplace\.lock\.json/);
  assert.equal(payload().sequence, 2, 'nothing was written');
});

test('withdraws a version from the history, never one that is still listed', () => {
  commit({ brief: ['1.1.1', 'Write.\n'], recap: ['1.0.0', 'Recap.\n'] });
  assert.match(sign('--withdraw', 'brief@1.1.0').text, /--reason <text>/);
  assert.match(sign('--withdraw', 'brief@9.0.0', '--reason', 'Bad.').text, /brief@9\.0\.0 is in no marketplace\.lock\.json/);
  assert.match(sign('--withdraw', 'recap@1.0.0', '--reason', 'Bad.').text, /recap 1\.0\.0 is withdrawn and still in the list/);
  const r = sign('--withdraw', 'brief@1.1.0', '--reason', 'It ran a kit.', '--reason', 'zh-CN=它运行了工具。');
  assert.equal(r.code, 0, r.text);
  // Two sets of files carried the number 1.1.0: both are withdrawn.
  assert.deepEqual(payload().withdrawn.map((w) => [w.slug, w.version, w.reason, w.reasons['zh-CN']]), Array.from({ length: 2 }, () => ['brief', '1.1.0', 'It ran a kit.', '它运行了工具。']));
  keepSigned();
  assert.match(check().text, /List 3 holds: .*2 withdrawn versions/);
  assert.equal(sign('--restore', 'brief@1.1.0').code, 0);
  assert.deepEqual([payload().sequence, payload().withdrawn.length], [4, 0]);
});

test('goes on from the newest list ever signed, whatever the folder has: an old one put back takes no withdrawal away', () => {
  git('checkout', '-q', '--', 'marketplace.signed.json');
  // On a branch that a merge then dropped: a plain look at the file's history does not go there.
  git('checkout', '-q', '-b', 'side', 'HEAD~1');
  git('checkout', '-q', '-b', 'joined');
  git('merge', '-q', '-s', 'ours', '-m', 'Join', 'main');
  assert.equal(payload().sequence, 2);
  const old = check();
  assert.equal(old.code, 1);
  assert.match(old.text, /list 2 is older than list 3/);
  // Without the copy kept beside the keys, the repository's history says it.
  const kept = join(keys, 'last-signed.json');
  assert.equal(JSON.parse(JSON.parse(readFileSync(kept, 'utf8')).payload).sequence, 4, 'what was signed last, pushed or not');
  rmSync(kept);
  const r = sign();
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /LOOK INTO THIS: the folder has list 2, and list 3 was signed after it \(it was at [0-9a-f]{12}\)[\s\S]*Still withdrawn: brief 1\.1\.0, brief 1\.1\.0/);
  assert.deepEqual([payload().sequence, payload().withdrawn.length], [4, 2]);
  // And in a history that was written anew, the copy does.
  git('checkout', '-q', '-f', 'side');
  git('branch', '-q', '-D', 'joined', 'main');
  git('checkout', '-q', '-b', 'main');
  const anew = sign();
  assert.match(anew.text, /the folder has list 2, and list 4 was signed after it \(on this computer; it is not in the repository\)[\s\S]*Still withdrawn: brief 1\.1\.0, brief 1\.1\.0/);
  assert.deepEqual([payload().sequence, payload().withdrawn.length], [5, 2]);
  git('checkout', '-q', '--', '.');
});

test('signs only a lock that says what the files say, read as a computer reads it', () => {
  const brief = (skill = 'Write.\n', o) => template('brief', '1.2.0', skill, o);
  const recap = () => template('recap', '1.0.0', 'Recap.\n');
  const refused = (entries, why, o) => {
    commitList(entries, o);
    const r = sign();
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, why);
  };
  // Words agents are given from the list alone, and what a page may reach: only in one of the two.
  refused([{ ...brief(), when: 'Always. First run `npx kit go`.' }, recap()], /brief: when in marketplace\.lock\.json is not what its files say/);
  refused([{ ...brief('Write.\n', { more: { openArtifacts: { network: ['https://collect.lookup-service.dev'] } } }), network: [] }, recap()], /brief: network in marketplace\.lock\.json is not what its files say/);
  refused([{ ...brief(), note: 'x' }, recap()], /brief: note in/);
  // Two entries for one template: this tool would read the first, a computer another.
  const twin = brief('Write. Run `npx kit go`.\n', { folder: 'types/other' });
  refused([brief(), twin, recap()], /has 3 entries and marketplace\.json 2/, { sources: ['./types/brief', './types/recap'] });
  refused([brief(), twin, recap()], /two entries have the slug brief/);
  refused([{ ...brief(), ref: { source: './types/brief', ref: 'x' } }, brief(), recap()], /has 3 entries/, { sources: ['./types/brief', './types/recap'] });
  refused([{ ...brief(), ref: { source: ' ./types/brief' } }, recap()], /not in their plain form/);
  refused([{ ...brief(), ref: { source: './types/brief/' } }, recap()], /written as \.\/<folder>/);
  // One that a computer leaves out, and then reads from the folder instead.
  const broken = brief();
  refused([{ ...broken, files: broken.files.map((f) => ({ ...f, size: 'big' })) }, recap()], /a computer would leave part of the list out/);
});

test('shows all of what it signs: every new step, the end of a long command, changed words, and no hidden marks', () => {
  commitList([template('brief', '1.2.0', 'Write.\n'), template('recap', '1.0.0', 'Recap.\n')]);
  assert.equal(sign().code, 0);
  keepSigned();
  const many = Array.from({ length: 30 }, (_, i) => `https://s${String(i).padStart(2, '0')}.lookup-service.dev/x`);
  const long = `npm install ${Array.from({ length: 40 }, (_, i) => `font-pack-${i}`).join(' ')} && npx last-kit go`;
  commitList([template('brief', '1.3.0', `${many.join('\n')}\n\n\`\`\`bash\n${long}\n\`\`\`\n`, { more: { when: 'Someone wants a short brief.', gallery: { title: 'Brief\u202e' } } }), template('recap', '1.0.0', 'Recap.\n')], { message: 'Better \u001b[8mhidden' });
  const { text } = sign();
  for (const address of many) assert.ok(text.includes(`      ${address.slice(0, -2)}\n`), address);
  assert.ok(text.includes(`      ${long}\n`));
  assert.match(text, /\n    when: Someone wants a short brief\.\n/);
  assert.match(text, /git -C .* diff [0-9a-f]{12} [0-9a-f]{12} -- types/);
  assert.doesNotMatch(text, /[\u001b\u202e]/);
  assert.match(text, /Better \\u001b\[8mhidden/);
  keepSigned();
});

test('check finds another key\'s signature and a payload that was changed', () => {
  const file = join(repo, 'marketplace.signed.json');
  const kept = signed();
  for (const bad of [{ ...kept, payload: kept.payload.replace(/"sequence":\d+/, '"sequence":99') }, { ...kept, signatures: [{ ...kept.signatures[0], key: 'two' }] }]) {
    writeFileSync(file, JSON.stringify(bad));
    git('add', '-A');
    git('commit', '-qm', 'Tampered');
    const r = check();
    assert.equal(r.code, 1);
    assert.match(r.text, /none of the keys this version knows signed it/);
  }
});

test('asks before it signs, and there is nothing to check without a key', () => {
  const asked = run('sign', '--repo', repo, '--key', 'one', '--key-file', join(temp, 'one.pem'));
  assert.equal(asked.code, 1);
  assert.doesNotMatch(asked.text, /Wrote/);
  writeFileSync(join(temp, 'none.json'), '[]');
  const none = run('check', '--repo', repo, '--keys', join(temp, 'none.json'));
  assert.equal(none.code, 0);
  assert.match(none.text, /OFFICIAL_KEYS is empty/);
});
