/**
 * Base64 both ways, in Node and in a web page alike: a site's Shell runs the providers in the viewer's browser
 * (`browser.ts`), where there is no `Buffer`.
 */

const CHUNK = 0x8000;

/** Bytes as base64. */
export function bytesToBase64(bytes: Uint8Array): string {
  const node = (globalThis as { Buffer?: { from(data: Uint8Array): { toString(encoding: 'base64'): string } } }).Buffer;
  if (node) return node.from(bytes).toString('base64');
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}

/** The bytes base64 stands for (characters outside the alphabet are left out, as `Buffer` does). */
export function base64ToBytes(text: string): Uint8Array {
  const node = (globalThis as { Buffer?: { from(data: string, encoding: 'base64'): Uint8Array } }).Buffer;
  if (node) return new Uint8Array(node.from(text, 'base64'));
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
  const binary = atob(clean + '='.repeat((4 - (clean.length % 4)) % 4));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
