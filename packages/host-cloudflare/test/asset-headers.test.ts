import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { cloudflareAssetHeaders, isHashedAssetName } from '../../../deploy/cloudflare/asset-headers.mjs';

describe('cloudflare static asset headers', () => {
  it('recognizes Vite 8-char hashes and 12-hex build hashes without matching plain names', () => {
    assert.equal(isHashedAssetName('index-Ca_9xNA0.js'), true);
    assert.equal(isHashedAssetName('events-worker-a5a4122597e8.js'), true);
    assert.equal(isHashedAssetName('media-providers-c8e51b44bb11.js'), true);
    assert.equal(isHashedAssetName('chart-frame.txt'), false);
    assert.equal(isHashedAssetName('interactive-frame.txt'), false);
    assert.equal(isHashedAssetName('support.js'), false);
  });

  it('caches hashed editor assets as immutable while detaching non-hashed files to no-cache', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oa-cf-headers-'));
    try {
      mkdirSync(join(dir, 'design', 'assets'), { recursive: true });
      writeFileSync(join(dir, 'design', 'assets', 'index-dSbz_NSq.js'), '');
      mkdirSync(join(dir, 'sheets', 'assets'), { recursive: true });
      writeFileSync(join(dir, 'sheets', 'assets', 'index-AbCd1234.js'), '');
      writeFileSync(join(dir, 'sheets', 'assets', 'chart-frame.txt'), '');
      writeFileSync(join(dir, 'sheets', 'assets', 'interactive-frame.txt'), '');

      const text = cloudflareAssetHeaders(dir);
      assert.match(text, /\/_open-artifacts\/shell\/assets\/\*\n {2}Cache-Control: public, max-age=31536000, immutable/);
      assert.match(text, /\/_open-artifacts\/editors\/design\/assets\/\*\n {2}Cache-Control: public, max-age=31536000, immutable/);
      assert.match(text, /\/_open-artifacts\/editors\/sheets\/assets\/\*\n {2}Cache-Control: public, max-age=31536000, immutable/);
      assert.match(text, /\/_open-artifacts\/editors\/sheets\/assets\/chart-frame\.txt\n {2}! Cache-Control\n {2}Cache-Control: no-cache/);
      assert.match(text, /\/_open-artifacts\/editors\/sheets\/assets\/interactive-frame\.txt\n {2}! Cache-Control\n {2}Cache-Control: no-cache/);
      assert.doesNotMatch(text, /index-dSbz_NSq\.js/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
