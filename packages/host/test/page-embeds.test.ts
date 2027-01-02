/**
 * A page's `embed` on a site (`core/page-embeds.ts`): the links that name an artifact here (its
 * `open-artifacts://artifact/` address and its Shell on this site, a query and a trailing slash aside), and the answer
 * for a viewer: the artifact's id, type and title while they may open it, else nothing, whatever the reason.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CurrentAccess, PrincipalRef } from '../src/core/authz/access.ts';
import { embedLinkArtifactId, pageEmbedTarget } from '../src/core/page-embeds.ts';
import type { ArtifactRow } from '../src/core/types.ts';

const APP = 'https://app.example.com';
const ID = 'art_0123456789abcdefghijklm';

describe('embedLinkArtifactId', () => {
  it("reads an artifact's address and its Shell on this site, with a query or a trailing slash", () => {
    for (const link of [
      `open-artifacts://artifact/${ID}`,
      `open-artifacts://artifact/${ID}/`,
      `open-artifacts://artifact/${ID}?v=2`,
      ` open-artifacts://artifact/${ID} `,
      `${APP}/a/${ID}`,
      `${APP}/a/${ID}/`,
      `${APP}/a/${ID}?toolbar=0&ask=0`,
      `${APP}:443/a/${ID}`,
      `HTTPS://APP.EXAMPLE.COM/a/${ID}`,
    ]) {
      assert.equal(embedLinkArtifactId(link, APP), ID, link);
    }
    assert.equal(embedLinkArtifactId(`${APP}/a/${ID}`, `${APP}/`), ID, 'the app origin as configured, with its slash');
  });

  it('names nothing for another site, this computer, another path, a bare id or something that is no id', () => {
    for (const link of [
      ID,
      `https://other.example.com/a/${ID}`,
      `http://app.example.com/a/${ID}`,
      `https://app.example.com:8443/a/${ID}`,
      `http://localhost:4319/a/${ID}`,
      `${APP}/f/fld_0123456789/${ID}`,
      `${APP}/a/${ID}/player`,
      `${APP}/s/${ID}`,
      `${APP}/a/art_UPPER0123456`,
      `${APP}/a/not-an-id`,
      `${APP}/a/%E0%A4%A`,
      `open-artifacts://artifact/not-an-id`,
      `open-artifacts://artifact/${ID}/more`,
      `open-artifacts://type/page`,
      `open-artifact://artifact/${ID}`,
      `javascript:alert(1)`,
      '/a/' + ID,
      '',
    ]) {
      assert.equal(embedLinkArtifactId(link, APP), null, link);
    }
  });
});

describe('pageEmbedTarget', () => {
  const ADA: PrincipalRef = { kind: 'user', id: 'u_ada' };
  const row = (over: Partial<ArtifactRow> = {}): ArtifactRow => ({ id: ID, type: 'slides', title: 'Spring deck', trashedAt: null, ...over }) as ArtifactRow;
  const lookups = (answer: CurrentAccess | null): { asked: Array<[string, PrincipalRef]>; roleOf: (id: string, ref: PrincipalRef) => Promise<CurrentAccess | null> } => {
    const asked: Array<[string, PrincipalRef]> = [];
    const roleOf = async (id: string, ref: PrincipalRef): Promise<CurrentAccess | null> => {
      asked.push([id, ref]);
      return answer;
    };
    return { asked, roleOf };
  };
  const access = (artifact: ArtifactRow): CurrentAccess => ({ role: 'viewer', principal: { kind: 'user', id: 'u_ada', name: 'Ada' } as CurrentAccess['principal'], artifact });

  it("answers the artifact's id, type and title, looked up for the viewer", async () => {
    const { asked, roleOf } = lookups(access(row()));
    assert.deepEqual(await pageEmbedTarget(`${APP}/a/${ID}`, ADA, APP, roleOf), { id: ID, type: 'slides', title: 'Spring deck' });
    assert.deepEqual(asked, [[ID, ADA]]);
  });

  it('names nothing without access, in the trash, without a viewer or for a link that names nothing here', async () => {
    assert.equal(await pageEmbedTarget(`open-artifacts://artifact/${ID}`, ADA, APP, lookups(null).roleOf), null);
    assert.equal(await pageEmbedTarget(`open-artifacts://artifact/${ID}`, ADA, APP, lookups(access(row({ trashedAt: '2026-12-01T00:00:00.000Z' }))).roleOf), null);
    const unasked = lookups(access(row()));
    assert.equal(await pageEmbedTarget(`open-artifacts://artifact/${ID}`, undefined, APP, unasked.roleOf), null);
    assert.equal(await pageEmbedTarget(`https://other.example.com/a/${ID}`, ADA, APP, unasked.roleOf), null);
    assert.deepEqual(unasked.asked, [], 'nothing is looked up for no viewer or another site');
  });
});
