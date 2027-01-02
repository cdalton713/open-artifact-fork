import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createProjectSync, type ProjectSyncOptions } from '@openartifactsai/editor-kit';
import { ArtifactError, type PublishBatch } from '@openartifactsai/runtime';
import { compileSlide, DECK_PATH, slideIdFromPath, type Slide } from '@openartifactsai/slides-core';
import { isDirty, saveBatch, useDeck, type RemoteOutcome, type SentBatch } from '../src/state/deck.ts';

/* What this tab wrote itself is not someone else's change, whether or not the host's answer arrived. */

const file = 'project/slides/a.html';
const page = (text: string, id = 'a'): string => `<section id="${id}"><p>${text}</p></section>`;
const model = (text: string, id = 'a'): Slide => compileSlide(page(text, id), { id, lints: false }).slide;
const doc = () => useDeck.getState();
const type = (text: string): void => doc().apply('Edit text', { slides: { a: model(text) } });
const shown = (): string => JSON.stringify(doc().slides.a?.slide).match(/"text":"([^"]*)"/)?.[1] ?? '';

/** Sends what is unsaved. The answer is lost unless the caller acknowledges it. */
function send(): { sent: SentBatch; text: string } {
  const { batch, sent } = saveBatch(doc());
  return { sent, text: batch[file]?.content ?? '' };
}

function saved(hash: string): string {
  const { sent, text } = send();
  doc().acknowledge(sent, { [file]: hash });
  return text;
}

beforeEach(() => {
  doc().load({
    title: 'Deck',
    readOnly: false,
    index: { text: JSON.stringify({ v: 5, title: 'Deck', order: ['a'] }), hash: 'i1' },
    slides: { a: { text: page('One'), hash: 'h1' } },
  });
  useDeck.setState({ undo: [], redo: [], kept: [] });
});

describe('a save whose answer was lost', () => {
  it('takes its own text as that answer while the same line is still being typed', () => {
    type('One two');
    const lost = send();
    type('One two three');
    assert.equal(doc().remoteSlide('a', lost.text, 'h2'), 'same');
    assert.equal(doc().slides.a?.conflict, undefined);
    assert.equal(shown(), 'One two three');
    const next = saveBatch(doc()).batch[file];
    assert.equal(next?.ifMatch, 'h2');
    assert.match(next?.content ?? '', /One two three/);
  });

  it('knows each of several unanswered saves, and none from before the last one answered', () => {
    type('One two');
    const first = send();
    type('One two three');
    const second = send();
    type('One two three four');
    assert.equal(doc().remoteSlide('a', second.text, 'h3'), 'same');
    assert.equal(doc().slides.a?.savedText, second.text);
    // The earlier one is older than what the file is known to hold: not an answer any more.
    assert.equal(doc().remoteSlide('a', first.text, 'h2'), 'replaced');
    assert.equal(doc().slides.a?.hash, 'h3');
    assert.equal(shown(), 'One two three four');
  });

  it('still asks when the text is someone else\u2019s', () => {
    type('One two');
    const lost = send();
    type('One two three');
    const theirs = page('One, theirs').replace('<p>', '<p style="color: red">');
    assert.equal(doc().remoteSlide('a', theirs, 'h2'), 'conflict');
    doc().resolveConflict('a', 'mine');
    // Their version came after the lost save, so the text of that save is news again.
    type('One two four');
    assert.equal(doc().remoteSlide('a', lost.text, 'h3'), 'conflict');
  });

  it('does not bring back a slide deleted since', () => {
    type('One two');
    const lost = send();
    doc().apply('Delete slide', { slides: { a: null } });
    assert.equal(doc().remoteSlide('a', lost.text, 'h2'), 'same');
    assert.equal(doc().slides.a, undefined);
    assert.equal(saveBatch(doc()).batch[file], null);
    doc().undoStep();
    assert.equal(shown(), 'One two');
  });

  it('writes a slide back whose lost delete was undone', () => {
    doc().apply('Delete slide', { slides: { a: null } });
    send();
    doc().undoStep();
    assert.equal(doc().remoteSlide('a', null, null), 'same');
    assert.equal(shown(), 'One');
    assert.deepEqual(saveBatch(doc()).batch[file], { content: page('One'), ifMatch: null });
  });

  it('keeps an outline changed again after the lost save', () => {
    doc().apply('Retitle', { index: { ...doc().index, title: 'Second' } });
    const lost = saveBatch(doc()).batch[DECK_PATH]?.content ?? '';
    doc().apply('Retitle', { index: { ...doc().index, title: 'Third' } });
    assert.equal(doc().remoteIndex(lost, 'i2'), 'same');
    assert.equal(doc().index.title, 'Third');
    assert.equal(saveBatch(doc()).batch[DECK_PATH]?.ifMatch, 'i2');
  });

  it('is forgotten when the deck is opened again', () => {
    type('One two');
    const lost = send();
    doc().load({
      title: 'Deck',
      readOnly: false,
      index: { text: JSON.stringify({ v: 5, title: 'Deck', order: ['a'] }), hash: 'i1' },
      slides: { a: { text: page('One'), hash: 'h1' } },
    });
    assert.equal(doc().remoteSlide('a', lost.text, 'h2'), 'applied');
  });
});

describe('a version this tab has saved over', () => {
  it('is taken only once the file still holds it', () => {
    type('One two');
    const older = saved('h2');
    type('One two three');
    saved('h3');
    assert.equal(doc().remoteSlide('a', older, 'h4'), 'replaced');
    assert.equal(shown(), 'One two three');
    assert.deepEqual(doc().kept, []);
    assert.notEqual(doc().remoteSlide('a', older, 'h4', true), 'replaced');
    assert.equal(shown(), 'One two');
    assert.equal(doc().slides.a?.hash, 'h4');
  });

  it('is someone else\u2019s change once their version came between', () => {
    type('One two');
    const older = saved('h2');
    type('One two three');
    saved('h3');
    doc().remoteSlide('a', page('Theirs'), 'h4');
    assert.equal(doc().remoteSlide('a', older, 'h5'), 'applied');
    assert.equal(shown(), 'One two');
  });

  it('is checked for the outline too', () => {
    const retitle = (title: string, hash: string): string => {
      doc().apply('Retitle', { index: { ...doc().index, title } });
      const { batch, sent } = saveBatch(doc());
      doc().acknowledge(sent, { [DECK_PATH]: hash });
      return batch[DECK_PATH]?.content ?? '';
    };
    const older = retitle('Second', 'i2');
    retitle('Third', 'i3');
    assert.equal(doc().remoteIndex(older, 'i4'), 'replaced');
    assert.equal(doc().index.title, 'Third');
    assert.equal(doc().remoteIndex(older, 'i4', true), 'applied');
    assert.equal(doc().index.title, 'Second');
  });
});

/** A host that writes what it is sent and then loses the connection as often as asked, and the deck saving to it. */
function connect() {
  const files = new Map([[DECK_PATH, { text: '', hash: 'i1' }], [file, { text: page('One'), hash: 'h1' }]]);
  const timers = new Set<{ run: () => void; ms: number }>();
  const outcomes: RemoteOutcome[] = [];
  let version = 1;
  let losing = 0;
  const artifact = {
    readText: async (path: string) => files.get(path)!.text,
    list: async () => Object.fromEntries([...files].map(([path, { hash, text }]) => [path, { sha256: hash, size: text.length }])),
    onChange: () => () => undefined,
    async publish(batch: PublishBatch) {
      const conflicts = Object.entries(batch).flatMap(([path, change]) => {
        const actual = files.get(path)?.hash ?? null;
        return change && change.ifMatch !== undefined && change.ifMatch !== actual ? [{ path, expected: change.ifMatch, actual }] : [];
      });
      if (conflicts.length) throw new ArtifactError('conflict', 'stale', conflicts);
      const hashes: Record<string, string | null> = {};
      for (const [path, change] of Object.entries(batch)) {
        hashes[path] = change ? `h${++version}` : null;
        if (change) files.set(path, { text: change.content, hash: hashes[path]! });
        else files.delete(path);
      }
      if (losing-- > 0) throw new ArtifactError('unavailable', 'Failed to fetch');
      return { hashes };
    },
  };
  const options: ProjectSyncOptions<SentBatch, undefined> = {
    artifact: () => artifact,
    saveDelay: 700,
    readOnly: () => doc().readOnly,
    isDirty: () => isDirty(doc()),
    save: () => doc().save,
    setSave: (save) => doc().setSave(save),
    collect: () => saveBatch(doc()),
    acknowledge: (sent, hashes) => doc().acknowledge(sent, hashes),
    lostWriteAccess: () => undefined,
    rereads: true,
    remote: {
      begin: () => undefined,
      file: (path) => ({
        hash: doc().slides[slideIdFromPath(path) ?? '']?.hash,
        apply(text, hash, settled) {
          const outcome = doc().remoteSlide(slideIdFromPath(path)!, text, hash, settled);
          outcomes.push(outcome);
          return outcome === 'replaced' ? 'again' : undefined;
        },
      }),
      end: () => undefined,
    },
    watchChanges: () => undefined,
    watchTextEdit: () => undefined,
    timers: {
      set(run, ms) {
        const timer = { run, ms };
        timers.add(timer);
        return timer;
      },
      clear: (timer) => void timers.delete(timer as { run: () => void; ms: number }),
    },
    window: null,
  };
  const sync = createProjectSync(options);
  return {
    sync,
    files,
    outcomes,
    loseReplies: (count: number) => (losing = count),
    /** Runs what is due, until nothing is waiting. */
    async run() {
      for (let round = 0; round < 50; round++) {
        await new Promise((resolve) => setImmediate(resolve));
        const [timer] = timers;
        if (!timer) return;
        timers.delete(timer);
        timer.run();
      }
      assert.fail('never settles');
    },
  };
}

describe('saving through a connection that drops', () => {
  it('ends with the last text typed and asks nothing', async () => {
    const { sync, files, outcomes, loseReplies, run } = connect();
    loseReplies(2);
    type('One two');
    await sync.flush();
    assert.equal(doc().save, 'offline');
    assert.match(files.get(file)!.text, /One two</);
    type('One two three');
    await run();
    assert.match(files.get(file)!.text, /One two three</);
    assert.equal(doc().slides.a?.conflict, undefined);
    assert.equal(doc().save, 'saved');
    assert.equal(isDirty(doc()), false);
    assert.deepEqual(new Set(outcomes), new Set(['same']));
  });

  it('still merges what someone else wrote over the lost save', async () => {
    const { sync, files, loseReplies, run } = connect();
    loseReplies(1);
    type('One two');
    await sync.flush();
    files.set(file, { text: `<section id="a"><p>One</p><p>Theirs</p></section>`, hash: 'theirs' });
    type('One two three');
    await run();
    assert.match(files.get(file)!.text, /One two three</);
    assert.match(files.get(file)!.text, /Theirs</);
    assert.equal(doc().save, 'saved');
  });
});
