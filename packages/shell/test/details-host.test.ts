/**
 * The title and thumbnail on a type server's own Shell: shown only when the page that mounts the Shell keeps the details
 * (`setDetailsHost`), and what each save through the page leaves shown.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { detailsRights, hostPickThumbnail, hostRename, setDetailsHost, useDetailsHost, type DetailsAsked } from '../src/shell/details-host.ts';

afterEach(() => setDetailsHost(null));

const asked = (over: Partial<DetailsAsked>): DetailsAsked => ({ typeServer: false, mayEdit: true, cloud: false, docs: false, docRenames: false, host: null, ...over });

describe('details rights', () => {
  it('with a Library: the title, and the thumbnail on this computer', () => {
    assert.deepEqual(detailsRights(asked({})), { title: true, thumbnail: true, view: true });
    assert.deepEqual(detailsRights(asked({ cloud: true })), { title: true, thumbnail: false, view: true });
    assert.deepEqual(detailsRights(asked({ docs: true })), { title: false, thumbnail: true, view: true }, 'a doc whose page does not rename it');
    assert.equal(detailsRights(asked({ mayEdit: false })), null);
  });

  it('on a type server’s own Shell: nothing unless its page keeps the details, then what it keeps', () => {
    assert.equal(detailsRights(asked({ typeServer: true })), null);
    assert.equal(detailsRights(asked({ typeServer: true, host: {} })), null, 'a page that keeps nothing');
    assert.deepEqual(detailsRights(asked({ typeServer: true, host: { rename() {} } })), { title: true, thumbnail: false, view: false });
    const pictures = { pickThumbnail: () => ({ thumbnail: null, thumbnailPicked: false }) };
    assert.deepEqual(detailsRights(asked({ typeServer: true, host: pictures })), { title: false, thumbnail: true, view: false });
    assert.deepEqual(detailsRights(asked({ typeServer: true, host: { ...pictures, viewPicture: async () => new Blob() } })), { title: false, thumbnail: true, view: true });
    assert.deepEqual(detailsRights(asked({ typeServer: true, docs: true, docRenames: true, host: pictures })), { title: true, thumbnail: true, view: false }, 'a doc’s page renames it');
    assert.equal(detailsRights(asked({ typeServer: true, mayEdit: false, host: { rename() {} } })), null, 'a viewer');
  });
});

describe('details kept by the page', () => {
  it('starts from the page’s thumbnail and keeps what each save shows', async () => {
    const kept: Array<string | null> = [];
    setDetailsHost({
      thumbnail: 'blob:first',
      async rename(title) {
        kept.push(title);
      },
      pickThumbnail(picture) {
        kept.push(picture);
        return { thumbnail: picture ?? 'blob:first', thumbnailPicked: picture !== null };
      },
    });
    assert.deepEqual(useDetailsHost.getState().thumbnail, 'blob:first');
    await hostRename('Launch plan');
    await hostPickThumbnail('data:image/jpeg;base64,/9j/2Q==');
    assert.deepEqual(kept, ['Launch plan', 'data:image/jpeg;base64,/9j/2Q==']);
    assert.equal(useDetailsHost.getState().title, 'Launch plan');
    assert.equal(useDetailsHost.getState().thumbnailPicked, true);
    await hostPickThumbnail(null);
    assert.deepEqual([useDetailsHost.getState().thumbnail, useDetailsHost.getState().thumbnailPicked], ['blob:first', false]);
    setDetailsHost(null);
    assert.deepEqual([useDetailsHost.getState().title, useDetailsHost.getState().thumbnail], [null, null]);
  });

  it('keeps nothing from a save the page refuses', async () => {
    setDetailsHost({
      rename() {
        throw new Error('full');
      },
    });
    await assert.rejects(hostRename('Retro board'), /full/);
    assert.equal(useDetailsHost.getState().title, null);
    await assert.rejects(hostPickThumbnail(null), /not kept here/);
  });
});
