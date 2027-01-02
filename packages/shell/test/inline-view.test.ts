import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inlineView, pageAddress } from '../src/shell/model.ts';

describe('inline view', () => {
  const boot = { id: 'deck', page: 'http://localhost:8000/', type: 'slides' };
  const address = 'http://localhost:8100/a/deck';

  const dashboard = { id: 'sales', page: 'http://localhost:8001/', type: 'data' };
  const dashboardAddress = 'http://localhost:8100/a/sales';

  it('is the inline view only for a deck or a dashboard framed by another page', () => {
    assert.equal(inlineView(boot, address + '#view-inline', true), true);
    assert.equal(inlineView(dashboard, dashboardAddress + '#view-inline', true), true);
    assert.equal(inlineView(dashboard, dashboardAddress + '#view-inline', false), false);
    assert.equal(inlineView(dashboard, dashboardAddress, true), false);
    assert.equal(inlineView({ type: 'whiteboard' }, address + '#view-inline', true), false);
    assert.equal(inlineView(boot, address + '#view-inline', false), false);
    assert.equal(inlineView({ type: 'design' }, address + '#view-inline', true), false);
    assert.equal(inlineView(boot, address + '#slide-~7', true), false);
  });

  it('hands the inline fragment to the page only when the Shell is framed', () => {
    assert.equal(new URL(pageAddress(boot, address + '#view-inline', true)!).hash, '#view-inline');
    assert.equal(new URL(pageAddress(boot, address + '#view-inline')!).hash, '');
    assert.equal(new URL(pageAddress({ ...boot, type: 'design' }, address + '#view-inline', true)!).hash, '');
    assert.equal(new URL(pageAddress(boot, address + '#slide-~7', true)!).hash, '#slide-~7');
    assert.equal(new URL(pageAddress(dashboard, dashboardAddress + '#view-inline', true)!).hash, '#view-inline');
    assert.equal(new URL(pageAddress(dashboard, dashboardAddress + '#view-inline')!).hash, '');
    // This is also a valid card id, but a slide's view parameters are not.
    assert.equal(new URL(pageAddress(dashboard, dashboardAddress + '#slide-~7', true)!).hash, '#slide-~7');
    assert.equal(new URL(pageAddress(dashboard, dashboardAddress + '#page=7', true)!).hash, '');
  });
});

it('opens a dashboard card in a full editor or a read-only embedded view, in the requested language', () => {
  const boot = { type: 'data', id: 'h', page: 'http://localhost:8100/h' };
  const link = 'https://host.test/a/h?lang=zh-CN#profit';
  const editor = new URL(pageAddress(boot, link)!);
  assert.equal(editor.hash, '#profit');
  assert.equal(editor.searchParams.get('lang'), 'zh-CN');
  assert.equal(editor.searchParams.has('dashboard_view'), false);
  const embed = new URL(pageAddress(boot, link, true)!);
  assert.equal(embed.hash, '#profit');
  assert.equal(embed.searchParams.get('dashboard_view'), 'part');
  assert.equal(inlineView(boot, link, true), true);
  assert.equal(inlineView(boot, link, false), false);
  for (const hash of ['#settings', '#comment-hello', '#upgrade', '#sidebar', '#bad?bad']) {
    assert.equal(new URL(pageAddress(boot, 'https://host.test/' + hash, true)!).hash, '');
  }
});

// #196: a design canvas framed at one artboard shows that artboard alone, without the bar.
it('shows a design canvas framed at one artboard as that artboard alone', () => {
  const boot = { type: 'design', id: 'canvas', page: 'http://localhost:8100/canvas' };
  const shell = 'https://host.test/a/canvas';
  for (const hash of ['#artboard-phone', '#play-phone', '#play-screens%2FSign%20in.dc.html']) {
    assert.equal(inlineView(boot, shell + hash, true), true, hash);
    assert.equal(inlineView(boot, shell + hash, false), false, hash);
    const framed = new URL(pageAddress(boot, shell + hash, true)!);
    assert.equal(framed.hash, hash);
    assert.equal(framed.searchParams.get('design_view'), 'part');
    const top = new URL(pageAddress(boot, shell + hash)!);
    assert.equal(top.hash, hash, 'opened top level, the editor still opens the place');
    assert.equal(top.searchParams.has('design_view'), false);
  }
  // A page, or no place, keeps the whole canvas.
  for (const hash of ['', '#page-review', '#page=review', '#artboard-', '#artboard-a=b', '#preview-', '#preview-a=b']) {
    assert.equal(inlineView(boot, shell + hash, true), false, hash);
    assert.equal(inlineView(boot, shell + hash, false), false, hash);
    assert.equal(new URL(pageAddress(boot, shell + hash, true)!).searchParams.has('design_view'), false, hash);
    assert.equal(new URL(pageAddress(boot, shell + hash)!).searchParams.has('design_view'), false, hash);
  }
});

// #201: a preview shows the artboard alone without the bar at the top level too (a link or QR code opened on a phone).
it('shows a design canvas opened at a preview as that artboard alone, framed or not', () => {
  const boot = { type: 'design', id: 'canvas', page: 'http://localhost:8100/canvas' };
  const shell = 'https://host.test/a/canvas';
  for (const hash of ['#preview-phone', '#preview-screens%2FSign%20in.dc.html']) {
    for (const embedded of [false, true]) {
      assert.equal(inlineView(boot, shell + hash, embedded), true, hash);
      const page = new URL(pageAddress(boot, shell + hash, embedded)!);
      assert.equal(page.hash, hash);
      assert.equal(page.searchParams.get('design_view'), 'part', hash);
    }
    assert.equal(inlineView({ type: 'slides' }, shell + hash, false), false, 'only a design canvas');
  }
});
