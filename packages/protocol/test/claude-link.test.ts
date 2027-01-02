/**
 * `claude-link.ts`: which links an artifact is copied from, read without fetching anything. The daemon copies from
 * them and the home page offers a copy only of them, so both must take the same links and refuse the same others.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { importLinkKind, parseClaudeArtifactLink } from '../src/claude-link.ts';

const UUID = '693e2d4e-459c-4f63-9946-2860cf8628cb';
const PAGE_ID = 'Dzm1D2F2hB1Eg4wwGtfua2';
const SHARE_ID = 'abcdefghij0123456789';

describe('a claude.ai link', () => {
  test('its forms: a page, under /code/ too, or the content origin; query and fragment ignored', () => {
    assert.deepEqual(parseClaudeArtifactLink(`https://claude.ai/artifact/${PAGE_ID}#page-dcb81aee8d83`), {
      pageUrl: `https://claude.ai/artifact/${PAGE_ID}`,
      frame: null,
    });
    assert.equal(parseClaudeArtifactLink(` https://claude.ai/artifact/${PAGE_ID}/?from=share `)?.pageUrl, `https://claude.ai/artifact/${PAGE_ID}`);
    assert.equal(parseClaudeArtifactLink(`https://claude.ai/code/artifact/${UUID}`)?.pageUrl, `https://claude.ai/code/artifact/${UUID}`);
    assert.deepEqual(parseClaudeArtifactLink(`https://${UUID}.frame.claudeusercontent.com/_f/current/`), {
      pageUrl: `https://claude.ai/artifact/${UUID}`,
      frame: `https://${UUID}.frame.claudeusercontent.com`,
    });
    assert.equal(parseClaudeArtifactLink('http://127.0.0.1:9/artifact/abcdef123')?.pageUrl, 'http://127.0.0.1:9/artifact/abcdef123', 'plain http on loopback');
  });

  test('a page by type is the artifact page of the same id', () => {
    for (const type of ['slides', 'docs', 'motion', 'sheets']) {
      const link = `https://claude.ai/${type}/${PAGE_ID}?from=share#page-1`;
      assert.deepEqual(parseClaudeArtifactLink(link), { pageUrl: `https://claude.ai/artifact/${PAGE_ID}`, frame: null }, type);
      assert.equal(importLinkKind(link), 'claude', type);
    }
  });

  test('anything else is refused', () => {
    for (const bad of [
      `https://claude.ai/other/${PAGE_ID}`,
      `https://claude.ai/code/slides/${PAGE_ID}`,
      `https://claude.ai/slides/${PAGE_ID}/more`,
      'https://claude.ai/slides/abc',
      `http://claude.ai/artifact/${PAGE_ID}`,
      `https://user:pw@claude.ai/artifact/${PAGE_ID}`,
      `https://claude.ai:8443/artifact/${PAGE_ID}`,
      `https://example.com/artifact/${PAGE_ID}`,
      `https://claude.ai.example.com/artifact/${PAGE_ID}`,
      `https://claude.ai/artifacts/${PAGE_ID}`,
      `https://claude.ai/public/artifacts/${UUID}`,
      'https://claude.ai/artifact/abc',
      `https://claude.ai/artifact/${PAGE_ID}/more`,
      'https://not-a-uuid.frame.claudeusercontent.com/_f/current/',
      `http://${UUID}.frame.claudeusercontent.com/`,
      `https://${UUID}.frame.claudeusercontent.com:444/`,
      'not a link',
    ]) {
      assert.equal(parseClaudeArtifactLink(bad), null, bad);
    }
  });
});

describe('which kind of link an artifact is copied from', () => {
  test("a share's copy link or its page is a share's", () => {
    assert.equal(importLinkKind(`https://openartifacts.net/a/${SHARE_ID}/copy`), 'share');
    assert.equal(importLinkKind(`https://openartifacts.net/a/${SHARE_ID}`), 'share');
    assert.equal(importLinkKind(`https://openartifacts.net/a/${SHARE_ID}/copy.json`), 'share');
    assert.equal(importLinkKind(`http://127.0.0.1:8787/a/${SHARE_ID}/copy`), 'share', 'plain http on loopback');
  });

  test("a claude.ai page, under /code/ too, or its content origin is claude.ai's", () => {
    assert.equal(importLinkKind(`https://claude.ai/artifact/${PAGE_ID}#page-dcb81aee8d83`), 'claude');
    assert.equal(importLinkKind(`https://claude.ai/artifact/${PAGE_ID}?from=share`), 'claude');
    assert.equal(importLinkKind(`https://claude.ai/code/artifact/${UUID}`), 'claude');
    assert.equal(importLinkKind(`https://${UUID}.frame.claudeusercontent.com/_f/current/`), 'claude');
    assert.equal(importLinkKind('http://127.0.0.1:9/artifact/abcdef123'), 'claude', 'plain http on loopback');
  });

  test('anything else is neither', () => {
    for (const bad of [
      `http://claude.ai/artifact/${PAGE_ID}`,
      `http://openartifacts.net/a/${SHARE_ID}`,
      `https://example.com/artifact/${PAGE_ID}`,
      `https://openartifacts.net/b/${SHARE_ID}`,
      'https://openartifacts.net/a/short',
      `https://${UUID}.frame.claudeusercontent.com.example.com/`,
      'file:///a/abcdefghij0123456789',
      '',
      'hello',
    ]) {
      assert.equal(importLinkKind(bad), null, bad);
    }
  });
});
