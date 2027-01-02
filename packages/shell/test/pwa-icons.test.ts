import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildPwaIcons, renderPwaIcon } from '../src/pwa-icons.ts';
import { serviceWorkerScript } from '@openartifactsai/protocol';
import { LANGUAGE_KEY, LANGUAGES } from '../src/lib/language.ts';
import { shouldRegisterServiceWorker } from '../src/lib/pwa.ts';

function pngDimensions(bytes: Buffer): { width: number; height: number } {
  assert.deepEqual(bytes.subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  assert.equal(bytes.subarray(12, 16).toString('ascii'), 'IHDR');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe('PWA icons', () => {
  it('generates valid PNG files at 192, 512, maskable 512 and 180 apple-touch-icon sizes', () => {
    const icons = buildPwaIcons();
    assert.deepEqual(Object.keys(icons).sort(), [
      'pwa/apple-touch-icon.png',
      'pwa/icon-192.png',
      'pwa/icon-512.png',
      'pwa/icon-maskable-512.png',
    ]);
    assert.deepEqual(pngDimensions(icons['pwa/icon-192.png']!), { width: 192, height: 192 });
    assert.deepEqual(pngDimensions(icons['pwa/icon-512.png']!), { width: 512, height: 512 });
    assert.deepEqual(pngDimensions(icons['pwa/icon-maskable-512.png']!), { width: 512, height: 512 });
    assert.deepEqual(pngDimensions(icons['pwa/apple-touch-icon.png']!), { width: 180, height: 180 });
    // Deterministic output across calls.
    assert.deepEqual(renderPwaIcon(192, 'any'), icons['pwa/icon-192.png']);
  });
});

it('the Service Worker’s fallback page reads the choice of language where the Shell keeps it, and speaks every one', () => {
  const page = JSON.parse(/const OFFLINE_HTML = (".*");/.exec(serviceWorkerScript('1'))![1]!) as string;
  assert.ok(page.includes(`localStorage.getItem('${LANGUAGE_KEY}')`));
  for (const language of LANGUAGES) assert.ok(page.includes(`"${language}":{"offline":`), language);
});

describe('shouldRegisterServiceWorker', () => {
  const baseWin = (overrides: Record<string, unknown> = {}) => {
    const win: Record<string, unknown> = {
      isSecureContext: true,
      navigator: { serviceWorker: {}, userAgent: 'Mozilla/5.0 Chrome/135.0.0.0' },
      ...overrides,
    };
    if (!('parent' in overrides)) win.parent = win;
    return win as unknown as Window;
  };

  it('registers only on top-level secure non-Electron browser tabs', () => {
    assert.equal(shouldRegisterServiceWorker(baseWin()), true);
    assert.equal(shouldRegisterServiceWorker(baseWin(), { disabled: true }), false);
    assert.equal(shouldRegisterServiceWorker(baseWin({ isSecureContext: false })), false);
    assert.equal(shouldRegisterServiceWorker(baseWin({ parent: {} })), false);
    assert.equal(shouldRegisterServiceWorker(baseWin({ navigator: { userAgent: 'Mozilla/5.0' } })), false);
    assert.equal(
      shouldRegisterServiceWorker(baseWin({ navigator: { serviceWorker: {}, userAgent: 'Mozilla/5.0 Electron/35.0.0' } })),
      false,
    );
  });
});
