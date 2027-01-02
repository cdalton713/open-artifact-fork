/**
 * The site hub across a hibernation (`hub.ts`, `hub-rooms.ts`): the platform discards a quiet object's memory and runs
 * its constructor again on the next call. What the hub was told by the rooms is told once, so it must still be known
 * then: which rooms have pages open whose roles a plugin decides, which asked about a person's computer, and which run
 * an artifact of a published type.
 *
 * A hibernation is a new {@link SiteHub} on the same storage (`node:sqlite`): nothing in memory survives.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HostConfig } from '@openartifactsai/host';
import { SiteHub, type HubStorage } from '../src/hub.ts';
import { testStorage } from './sqlite.ts';

const config: HostConfig = {
  appOrigin: 'http://localhost:8787',
  contentOrigin: 'http://{id}.content.localhost:8787',
  signingKeys: ['z'.repeat(40)],
  auth: [{ kind: 'owner-key' }],
  owners: [],
  signup: 'invite',
  linkMaxRole: 'editor',
  publicAccess: true,
};

function storageOf(): HubStorage {
  return { sql: testStorage().sql, getAlarm: async () => null, setAlarm: async () => undefined };
}

describe('what the rooms told the hub outlives its hibernation', () => {
  const site = () => {
    const storage = storageOf();
    const refreshed: string[] = [];
    const told: string[] = [];
    const types: string[] = [];
    const systems: string[] = [];
    let connections = 1;
    let clock = 1_000;
    const wake = () =>
      new SiteHub({
        config,
        catalog: async () => {
          throw new Error('unused');
        },
        log: () => undefined,
        linkFeed: false,
        storage,
        clock: () => clock++,
        refreshRoom: async (room) => {
          refreshed.push(room);
          return { dropped: 0, connections };
        },
        notifyRoom: async (room) => void told.push(room),
        notifyType: async (room, type) => void types.push(`${room} ${type}`),
        notifySystem: async (room, system) => void systems.push(`${room} ${system}`),
      });
    return { wake, refreshed, told, types, systems, empty: () => void (connections = 0) };
  };

  it('a plugin that forgets every role reaches the open rooms of before', async () => {
    const { wake, refreshed } = site();
    const first = wake();
    first.awake('art-a');
    first.awake('art-b');
    first.awake('art-gone');
    first.forget('art-gone');
    assert.equal(await wake().refreshRooms(), 2);
    assert.deepEqual(refreshed.sort(), ['art-a', 'art-b']);
  });

  it('a room that asked about a person hears when their computer comes and goes', () => {
    const { wake, told } = site();
    const first = wake();
    first.online('u_ada', 'art-a');
    first.online('u_bob', 'art-b');
    first.online('u_ada', 'art-moved');
    first.online('u_bob', 'art-moved');
    const second = wake();
    second.setOnline('u_ada', 'link-1', true);
    assert.deepEqual(told, ['art-a']);
    assert.equal(second.stats().watchingRooms, 3);
  });

  it('a room running a published type hears of its new version', async () => {
    const { wake, types } = site();
    wake().watchType('art-a', 'acme/poster');
    assert.equal(await wake().typeChanged('acme/poster'), 1);
    assert.deepEqual(types, ['art-a acme/poster']);
  });

  it('a room that syncs a design system automatically hears that it changed, until it forgets or follows it no more', () => {
    const { wake, systems } = site();
    const first = wake();
    first.follow('art-a', ['ds-1', 'ds-2']);
    first.follow('art-b', ['ds-1']);
    first.follow('art-gone', ['ds-1']);
    first.forget('art-gone');
    const touch = (hub: SiteHub, id: string): string[] => {
      hub.emit('artifact-touched', { id, author: 'agent', paths: [] });
      return systems.splice(0).sort();
    };
    assert.deepEqual(touch(wake(), 'ds-1'), ['art-a ds-1', 'art-b ds-1']);
    assert.deepEqual(touch(wake(), 'ds-2'), ['art-a ds-2']);
    assert.deepEqual(touch(wake(), 'art-a'), [], 'nobody follows a canvas');
    wake().follow('art-a', ['ds-2']);
    assert.deepEqual(touch(wake(), 'ds-1'), ['art-b ds-1']);
    wake().follow('art-b', []);
    assert.deepEqual(touch(wake(), 'ds-1'), []);
  });

  it('a room found with no page left is asked no more, unless it spoke up since', async () => {
    const { wake, refreshed, empty } = site();
    const first = wake();
    first.awake('art-a');
    empty();
    await wake().refreshRooms();
    assert.equal(await wake().refreshRooms(), 0);
    assert.deepEqual(refreshed, ['art-a']);
    const second = wake();
    second.awake('art-a');
    assert.equal(await second.refreshRooms(), 1);
  });
});
