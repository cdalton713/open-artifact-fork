/**
 * The Shell's boot says which kinds of people the site lets an artifact be shared with by name (`OA_SHARE_PEOPLE`), so
 * the site's own Share panel offers only those: absent while the site allows every kind (a boot as before), the list
 * when it leaves a kind out, an empty list when nobody can be named.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { ShellBoot } from '@openartifactsai/protocol';
import { bootOf, makeApp, type TestApp } from './app-fixture.ts';

describe('the boot says which kinds of people can be named', () => {
  const apps: Record<string, TestApp> = {};
  before(async () => {
    apps.all = await makeApp();
    apps.listedAll = await makeApp({ env: { OA_SHARE_PEOPLE: 'group,email,domain' } });
    apps.email = await makeApp({ env: { OA_SHARE_PEOPLE: 'email' } });
    apps.none = await makeApp({ env: { OA_SHARE_PEOPLE: 'none' } });
  });
  after(async () => {
    for (const app of Object.values(apps)) await app.close();
  });

  const boot = async (app: TestApp): Promise<ShellBoot> => {
    const person = await app.person('Ada');
    const board = await app.artifact(person.user, { title: 'Kinds' });
    const response = await app.fetch(`/a/${board.id}`, { cookie: person.cookie });
    assert.equal(response.status, 200);
    return bootOf(await response.text()) as ShellBoot;
  };

  it('every kind: nothing said, as a host that predates it', async () => {
    assert.equal((await boot(apps.all!)).cloud?.people, undefined);
    assert.equal((await boot(apps.listedAll!)).cloud?.people, undefined);
  });

  it('a kind left out: the kinds it allows, in their order', async () => {
    assert.deepEqual((await boot(apps.email!)).cloud?.people, ['email']);
  });

  it('nobody by name: an empty list', async () => {
    assert.deepEqual((await boot(apps.none!)).cloud?.people, []);
  });
});
