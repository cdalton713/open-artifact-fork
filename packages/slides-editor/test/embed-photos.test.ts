import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AT_REST_MS, createEmbedPhotos, type Photo } from '../src/lib/embed-photos.ts';

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A studio whose pages answer `first`, `rest`, and so on, and whose turns come when told. */
function studio(pictures: Array<string | null>) {
  const state = { look: 'light', opened: 0, patient: [] as boolean[], closed: 0, rests: [] as number[], shots: [] as boolean[], awaited: [] as boolean[], hurried: 0 };
  let begin: (() => void) | null = null;
  let rested: () => void = () => undefined;
  const photos = createEmbedPhotos<string>({
    open(patient) {
      state.opened++;
      state.patient.push(patient);
      return {
        async shoot(atRest) {
          state.shots.push(atRest);
          return pictures.shift() ?? null;
        },
        close: () => void state.closed++,
      };
    },
    queue: {
      join(take, awaited) {
        state.awaited.push(awaited);
        begin = () => void take();
        return {
          hurry: () => void state.hurried++,
          relax: () => undefined,
          leave() {
            const waiting = begin !== null;
            begin = null;
            return waiting;
          },
        };
      },
    },
    look: () => state.look,
    rest: (ms) => new Promise((resolve) => {
      state.rests.push(ms);
      rested = resolve;
    }),
  });
  return {
    photos,
    state,
    async turn() {
      const now = begin;
      begin = null;
      now?.();
      await settle();
    },
    async atRest() {
      rested();
      await settle();
    },
  };
}

describe('the pictures of an embed', () => {
  it('are one of the page just opened and then, 3000 ms later in the same page, one of it at rest', async () => {
    const { photos, state, turn, atRest } = studio(['first', 'rest']);
    const seen: Photo<string>[] = [];
    photos.watch((photo) => seen.push(photo));
    await turn();
    assert.equal(photos.best()?.picture, 'first');
    assert.deepEqual(state.rests, [AT_REST_MS]);
    assert.equal(AT_REST_MS, 3000);
    await atRest();
    assert.deepEqual(seen, [{ picture: 'first', atRest: false, look: 'light' }, { picture: 'rest', atRest: true, look: 'light' }]);
    assert.deepEqual(state.shots, [false, true]);
    assert.deepEqual([state.opened, state.closed], [1, 1]);
    assert.equal(await photos.now(), 'rest');
  });

  it('are not taken again while the one at rest looks as it would now', async () => {
    const { photos, state, turn, atRest } = studio(['first', 'rest']);
    photos.watch(() => undefined);
    await turn();
    await atRest();
    photos.watch(() => undefined);
    photos.review();
    assert.equal(await photos.now(), 'rest');
    assert.equal(state.opened, 1);
  });

  it('are taken again once the screen or a setting changed, the old one on show until then', async () => {
    const { photos, state, turn, atRest } = studio(['first', 'rest', 'dark first', 'dark rest']);
    photos.watch(() => undefined);
    await turn();
    await atRest();
    state.look = 'dark';
    photos.review();
    assert.equal(photos.best()?.picture, 'rest');
    await turn();
    assert.deepEqual(photos.best(), { picture: 'dark first', atRest: false, look: 'dark' });
    await atRest();
    assert.equal(photos.best()?.picture, 'dark rest');
  });

  it('keep the one at rest over a first one of the same look', async () => {
    const { photos, state, turn, atRest } = studio(['first', 'rest', 'dark first', 'light again']);
    photos.watch(() => undefined);
    await turn();
    await atRest();
    state.look = 'dark';
    photos.review();
    state.look = 'light';
    await turn();
    assert.equal(photos.best()?.picture, 'rest');
  });

  it('for output are the first there is, and the page is not kept for another', async () => {
    const { photos, state, turn } = studio(['first']);
    const wanted = photos.now();
    assert.deepEqual(state.awaited, [true]);
    await turn();
    assert.equal(await wanted, 'first');
    assert.deepEqual(state.rests, []);
    assert.equal(state.closed, 1);
  });

  it('for output come at once when the page already waits for its turn', async () => {
    const { photos, state, turn } = studio(['first']);
    photos.watch(() => undefined);
    const wanted = photos.now();
    assert.equal(state.hurried, 1);
    await turn();
    assert.equal(await wanted, 'first');
    assert.equal(state.opened, 1);
  });

  it('give up their turn with the last thumbnail that shows them', async () => {
    const { photos, state, turn } = studio(['first']);
    const one = photos.watch(() => undefined);
    const other = photos.watch(() => undefined);
    one();
    other();
    await turn();
    assert.equal(state.opened, 0);
    photos.watch(() => undefined);
    await turn();
    assert.equal(photos.best()?.picture, 'first');
  });

  it('that failed leave none, and may be tried again', async () => {
    const { photos, state, turn } = studio([null, 'second']);
    const wanted = photos.now();
    await turn();
    assert.equal(await wanted, null);
    assert.equal(photos.best(), null);
    const again = photos.now();
    await turn();
    assert.equal(await again, 'second');
    assert.equal(state.closed, 2);
  });

  it('gives a page that was too slow longer when it is asked for again', async () => {
    const { photos, state, turn } = studio([null, 'late']);
    const first = photos.now();
    await turn();
    assert.equal(await first, null);
    const second = photos.now(true);
    await turn();
    assert.equal(await second, 'late');
    assert.deepEqual(state.patient, [false, true]);
  });
});
