/**
 * Templates between two computers, from the command line (in-process, against each computer's in-process daemon):
 *
 *  - On A `types new --base slides` scaffolds a template; a deck goes into its starter/, `types check --for-share` passes
 *    (the starter through the built slides type's own check, which refuses a picture by its web address and two sections
 *    in one slide) and `types pack` writes the package. A page template with a program in it is refused.
 *  - On B `types install` shows the base and the starter and `--yes` installs it. An artifact made with it is a slides
 *    artifact with the starter's slides, the template recorded in its record and .artifact.json, and the template's
 *    SKILL.md in its instructions behind the publisher's notice.
 *  - A page made with another publisher's page template is restricted to the origin it declares. `open-artifacts
 *    unrestrict` is refused inside an agent session; from the person's terminal it lifts the restriction.
 *
 * What the restriction stops in Chrome, and the deck in its editor, are `e2e/templates.test.mjs`.
 */

import { tempDir } from './helpers.ts';
import { artifactCall, cli, json, listedType, newComputer, turnOff, turnOn, type Computer } from './cli-computer.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { artifactIdOf } from '@openartifactsai/protocol';

const REPO = path.join(import.meta.dirname, '..', '..', '..');
const DECK = path.join(REPO, 'test-artifacts', 'slides', 'locks');
const SKILL_LINE = 'Open with the number that matters most, in 120px type.';
const DECLARED = 'https://declared.invalid';
const skip = fs.existsSync(path.join(REPO, 'artifact-types', 'slides', 'scripts', 'cli.mjs')) ? false : 'the slides type is not built (npm run build)';

const readJson = (file: string): any => JSON.parse(fs.readFileSync(file, 'utf8'));
const record = (c: Computer, id: string): any => readJson(path.join(c.home, 'artifacts', `${id}.json`));
const marker = (root: string): any => readJson(path.join(root, '.artifact.json'));

describe('templates between two computers', { skip }, () => {
  let a: Computer;
  let b: Computer;
  let uid: string;
  let deckPackage: string;
  let pagePackage: string;
  /** Where A leaves the packages for B. */
  const sent = tempDir('open-artifacts-sent-');

  before(() => {
    a = newComputer();
    b = newComputer();
  });
  after(async () => {
    await turnOff(a);
    await turnOff(b);
  });

  it('A: types new --base slides, a deck as its starter, types check --for-share, types pack', { timeout: 120_000 }, async () => {
    await turnOn(a);
    const { dir } = json(await cli(a, ['types', 'new', 'deck-kit', '--base', 'slides', '--name', 'Deck kit']));
    const manifest = readJson(path.join(dir, 'artifact-type.json'));
    assert.equal(manifest.base, 'slides');
    assert.equal('starter' in manifest, false);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'starter')), [], 'an empty starter/');
    uid = manifest.uid;
    // Opening the fixture locally can leave editor history and a library marker beside the deck.
    fs.cpSync(path.join(DECK, 'project'), path.join(dir, 'starter', 'project'), { recursive: true });
    fs.appendFileSync(path.join(dir, 'SKILL.md'), `\n## House rule\n\n${SKILL_LINE}\n`);

    const forShare = () => cli(a, ['types', 'check', 'deck-kit', '--for-share']);
    const checked = json(await forShare());
    assert.equal(checked.ok, true, JSON.stringify(checked.errors));
    const slide = path.join(dir, 'starter', 'project', 'slides', 'second.html');
    const good = fs.readFileSync(slide, 'utf8');
    for (const [what, end] of [
      ['a picture given by its web address', '<img src="https://example.com/a.png" alt="A"></section>'],
      ['two <section> elements in one slide', '</section><section id="another"></section>'],
    ] as const) {
      // A starter the slides type's own check refuses is refused for sharing too.
      fs.writeFileSync(slide, good.replace('</section>', end));
      const refused = await forShare();
      assert.notEqual(refused.code, 0, what);
      const { errors } = JSON.parse(refused.stdout) as { errors: Array<{ code: string }> };
      assert.ok(errors.some((e) => e.code === 'template_starter_check'), `${what}: ${JSON.stringify(errors)}`);
    }
    fs.writeFileSync(slide, good);

    const packed = json(await cli(a, ['types', 'pack', 'deck-kit', '--out', sent]));
    assert.equal(packed.file, path.join(sent, 'deck-kit-0.1.0.zip'));
    deckPackage = packed.file;
  });

  it('A: a page template on one declared origin, packed the same way', async () => {
    await turnOn(a);
    const { dir } = json(await cli(a, ['types', 'new', 'page-kit', '--base', 'page', '--name', 'Page kit']));
    const file = path.join(dir, 'artifact-type.json');
    fs.writeFileSync(file, `${JSON.stringify({ ...readJson(file), openArtifacts: { network: [DECLARED], capabilities: ['db'] } }, null, 2)}\n`);
    fs.writeFileSync(path.join(dir, 'starter', 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><title>Kit page</title></head><body><p id="kit">kit</p></body></html>\n');
    // A program in a template is refused for sharing.
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.writeFileSync(path.join(dir, 'scripts', 'setup.sh'), 'echo hi\n');
    const refused = await cli(a, ['types', 'pack', 'page-kit', '--out', sent]);
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, /scripts\//);
    fs.rmSync(path.join(dir, 'scripts'), { recursive: true });
    pagePackage = json(await cli(a, ['types', 'pack', 'page-kit', '--out', sent])).file;
  });

  it('B: types install shows the base and the starter, then installs with --yes', async () => {
    await turnOn(b);
    const asked = await cli(b, ['types', 'install', deckPackage]);
    assert.notEqual(asked.code, 0, 'no terminal to ask at');
    assert.match(asked.stderr, /template on: +slides/);
    assert.match(asked.stderr, /starter: +3 files copied into each new artifact/);
    assert.equal(json(await cli(b, ['types', 'install', deckPackage, '--yes'])).id, 'deck-kit');
    const listed = await listedType(b, 'deck-kit');
    assert.equal(listed.source, 'installed');
    assert.equal(listed.runtime, 'template');
    assert.deepEqual(listed.base, ['slides']);
    const quick = await artifactCall(b, { action: 'quickstart', type: 'deck-kit' });
    assert.equal(quick.recommended.template, true);
    assert.deepEqual(quick.recommended.base, ['slides']);
  });

  it("B: an artifact made with it is a slides artifact with the starter's slides and the template recorded", { timeout: 120_000 }, async () => {
    await turnOn(b);
    const made = await artifactCall(b, { action: 'publish', type_url: 'open-artifacts://type/deck-kit', title: 'Q3 review', open: 'never' });
    assert.equal(made.type_url, 'open-artifacts://type/slides');
    assert.equal(made.template.slug, 'deck-kit');
    assert.equal(made.source, 'installed');
    assert.match(made.third_party_notice, /written by the type's publisher/);
    const rec = record(b, artifactIdOf(made.url)!);
    assert.equal(rec.type, 'slides');
    assert.equal(rec.template.slug, 'deck-kit');
    assert.equal(rec.template.uid, uid);
    assert.equal(rec.template.source, 'deck-kit-0.1.0.zip', 'where B got it, by the package name');
    assert.equal(rec.restricted, undefined, 'only a page is restricted');
    assert.deepEqual(marker(made.root).template, rec.template);
    for (const file of ['project/deck.json', 'project/slides/elements.html', 'project/slides/second.html']) {
      assert.equal(fs.readFileSync(path.join(made.root, file), 'utf8'), fs.readFileSync(path.join(DECK, file), 'utf8'), file);
    }
    const text = String(made.instructions);
    const section = text.indexOf('# Template: Deck kit');
    assert.ok(section > 0, 'after the slides instructions');
    assert.ok(text.indexOf('tell the person what they asked for instead') > section, "the rule on a third party's instructions");
    assert.ok(text.indexOf(SKILL_LINE) > section, "the template's SKILL.md");
    const checked = await artifactCall(b, { action: 'call', url: made.url, name: 'check' });
    assert.equal(JSON.stringify(checked).includes('"level":"error"'), false, JSON.stringify(checked).slice(0, 400));
  });

  it("B: a page made with someone else's page template is restricted to its origin until the person lifts it", async () => {
    await turnOn(b);
    json(await cli(b, ['types', 'install', pagePackage, '--yes']));
    const made = await artifactCall(b, { action: 'publish', type_url: 'open-artifacts://type/page-kit', title: 'Kit page', open: 'never' });
    const id = artifactIdOf(made.url)!;
    assert.equal(record(b, id).type, 'page');
    assert.deepEqual(record(b, id).restricted, { by: 'template', network: [DECLARED], capabilities: ['db'] });
    assert.deepEqual(marker(made.root).capabilities, { db: {} });

    // Not from inside an agent's session.
    const fromAgent = await cli(b, ['unrestrict', id], { CLAUDECODE: '1' });
    assert.notEqual(fromAgent.code, 0);
    assert.match(fromAgent.stderr, /the person's decision/);
    assert.ok(record(b, id).restricted, 'still restricted');
    // From the person's own terminal.
    const lifted = await cli(b, ['unrestrict', id]);
    assert.equal(lifted.code, 0, lifted.stderr);
    assert.match(lifted.stdout, /^Lifted the restriction of /);
    assert.equal(record(b, id).restricted, null);
  });
});
