/**
 * Default design systems through the site's MCP tools: `quickstart` (its `related`) and `list` with `type:
 * "design-system"` put the one that applies first, marked `default` (`folder`, `you`, `site`): a folder's for a
 * new artifact filed there (`library_folder`, else the person's default folder), else the person's own, else the
 * site's. `list {scope: "folders"}` says each folder's `design_system`. A default that stops applying is not marked.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { artifactUrl } from '@openartifactsai/protocol';
import type { FolderRow } from '../src/core/catalog/folders.ts';
import type { ArtifactRow, UserRecord } from '../src/core/types.ts';
import { DESIGN_TYPES, makeMcpHost, type McpHost } from './mcp-fixture.ts';

type Item = { url: string; title: string; default?: string };
type Err = { code: string };

describe('MCP tools and default design systems', () => {
  let host: McpHost;
  let ada: UserRecord;
  let adaToken: string;
  let boToken: string;
  let productA: FolderRow;
  let productB: FolderRow;
  let team: FolderRow;
  let plain: FolderRow;
  let systemA: ArtifactRow;
  let systemB: ArtifactRow;
  let mine: ArtifactRow;
  let site: ArtifactRow;

  before(async () => {
    host = await makeMcpHost({ types: DESIGN_TYPES });
    const a = await host.person('Ada');
    const b = await host.person('Bo');
    ada = a.user;
    adaToken = (await host.connect(a.cookie)).access_token;
    boToken = (await host.connect(b.cookie)).access_token;
    const { catalog } = host;
    productA = await catalog.createFolder({ name: 'Product A', createdBy: ada.id });
    productB = await catalog.createFolder({ name: 'Product B', createdBy: ada.id });
    team = await catalog.createFolder({ name: 'Team', parentId: productA.id, createdBy: ada.id });
    plain = await catalog.createFolder({ name: 'Plain', createdBy: ada.id });
    const system = (title: string) => host.artifact(ada, { 'project/README.md': `# ${title}\n` }, { type: 'design-system', title });
    systemA = await system('A system');
    systemB = await system('B system');
    mine = await system('My system');
    site = await system('Site system');
    await catalog.moveArtifactToFolder(systemA.id, productA.id);
    await catalog.moveArtifactToFolder(systemB.id, productB.id);
    await catalog.updateFolder(productA.id, { designSystem: systemA.id });
    await catalog.updateFolder(productB.id, { designSystem: systemB.id });
    await catalog.setPersonalDesignSystem(ada.id, mine.id);
    await catalog.setGeneralAccess(site.id, 'public');
    await catalog.setSiteDesignSystem(site.id);
  });
  after(() => host.close());

  const related = async (token: string, extra: Record<string, unknown> = {}): Promise<Item[]> => {
    const out = await host.tool(token, 'Artifact', { action: 'quickstart', intent: 'mockup', ...extra });
    assert.equal(out.error, undefined, JSON.stringify(out));
    return (out.related ?? []) as Item[];
  };
  const systems = async (token: string, extra: Record<string, unknown> = {}): Promise<Item[]> => {
    const out = await host.tool(token, 'Artifact', { action: 'list', type: 'design-system', ...extra });
    assert.equal(out.error, undefined, JSON.stringify(out));
    return out.artifacts as Item[];
  };
  const marked = (items: Item[]) => items.filter((item) => item.default !== undefined).map((item) => ({ url: item.url, default: item.default }));

  it("quickstart marks each product folder's own system for a new artifact filed there", async () => {
    const a = await related(adaToken, { library_folder: productA.id });
    assert.equal(a[0]?.url, artifactUrl(systemA.id));
    assert.deepEqual(marked(a), [{ url: artifactUrl(systemA.id), default: 'folder' }]);
    const b = await related(adaToken, { library_folder: productB.id });
    assert.deepEqual(marked(b), [{ url: artifactUrl(systemB.id), default: 'folder' }]);
    // A folder inside one inherits it.
    assert.deepEqual(marked(await related(adaToken, { library_folder: team.id })), [{ url: artifactUrl(systemA.id), default: 'folder' }]);
    // A folder without one, and the top level: the person's own.
    assert.deepEqual(marked(await related(adaToken, { library_folder: plain.id })), [{ url: artifactUrl(mine.id), default: 'you' }]);
    assert.deepEqual(marked(await related(adaToken, { library_folder: 'top' })), [{ url: artifactUrl(mine.id), default: 'you' }]);
    const out = await host.tool(adaToken, 'Artifact', { action: 'quickstart', intent: 'mockup', library_folder: productA.id });
    assert.match(String(out.next), /marked default/);
  });

  it("list with type design-system puts the default first, marked, and takes library_folder", async () => {
    const a = await systems(adaToken, { library_folder: productA.id });
    assert.equal(a[0]?.url, artifactUrl(systemA.id));
    assert.deepEqual(marked(a), [{ url: artifactUrl(systemA.id), default: 'folder' }]);
    assert.equal(a.length, 4);
    assert.deepEqual(marked(await systems(adaToken)), [{ url: artifactUrl(mine.id), default: 'you' }]);
    // Another type, or a search, marks nothing.
    const boards = (await host.tool(adaToken, 'Artifact', { action: 'list', type: 'whiteboard' })).artifacts as Item[];
    assert.deepEqual(marked(boards), []);
  });

  it('without library_folder, quickstart goes by where publish would file it: the default folder', async () => {
    await host.catalog.setDefaultFolderId(ada.id, productB.id);
    try {
      assert.deepEqual(marked(await related(adaToken)), [{ url: artifactUrl(systemB.id), default: 'folder' }]);
    } finally {
      await host.catalog.setDefaultFolderId(ada.id, null);
    }
    assert.deepEqual(marked(await related(adaToken)), [{ url: artifactUrl(mine.id), default: 'you' }]);
  });

  it("list scope folders says each folder's design system and where it comes from", async () => {
    const out = await host.tool(adaToken, 'Artifact', { action: 'list', scope: 'folders' });
    const byId = new Map((out.folders as Array<{ id: string; design_system?: unknown }>).map((f) => [f.id, f.design_system]));
    assert.deepEqual(byId.get(productA.id), { url: artifactUrl(systemA.id), title: 'A system', from: productA.id });
    assert.deepEqual(byId.get(team.id), { url: artifactUrl(systemA.id), title: 'A system', from: productA.id });
    assert.deepEqual(byId.get(productB.id), { url: artifactUrl(systemB.id), title: 'B system', from: productB.id });
    assert.equal(byId.get(plain.id), undefined);
  });

  it("someone else: not Ada's folders, not Ada's own; the site's, while everyone can open it", async () => {
    const out = await host.tool(boToken, 'Artifact', { action: 'quickstart', intent: 'mockup', library_folder: productA.id });
    assert.equal((out.error as Err)?.code, 'not_found', JSON.stringify(out));
    assert.deepEqual(marked(await related(boToken)), [{ url: artifactUrl(site.id), default: 'site' }]);
    // The site's default is added to a list that would leave it out (not Bo's own, not shared with him by name).
    assert.deepEqual(marked(await systems(boToken)), [{ url: artifactUrl(site.id), default: 'site' }]);
    await host.catalog.setGeneralAccess(site.id, 'restricted');
    try {
      assert.deepEqual(marked(await related(boToken)), []);
    } finally {
      await host.catalog.setGeneralAccess(site.id, 'public');
    }
  });

  it('a default stops applying in the trash, and the next level answers', async () => {
    await host.catalog.trashArtifact(systemA.id);
    try {
      assert.deepEqual(marked(await related(adaToken, { library_folder: productA.id })), [{ url: artifactUrl(mine.id), default: 'you' }]);
      await host.catalog.trashArtifact(mine.id);
      assert.deepEqual(marked(await related(adaToken, { library_folder: productA.id })), [{ url: artifactUrl(site.id), default: 'site' }]);
    } finally {
      await host.catalog.restoreArtifact(systemA.id);
      await host.catalog.restoreArtifact(mine.id);
    }
    assert.deepEqual(marked(await related(adaToken, { library_folder: productA.id })), [{ url: artifactUrl(systemA.id), default: 'folder' }]);
  });
});
