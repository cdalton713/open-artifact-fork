/**
 * What a page misses at a plain http address of the local network. No imports: the frame core (frame/core.ts) takes it
 * into a Worker's bundle too.
 */

/**
 * A page served over plain http at a LAN address is not a secure context, so
 * the browser leaves out `crypto.randomUUID`; the editors mint ids with it, and
 * so do the pages agents write.
 */
const SECURE_CONTEXT_SCRIPT =
  "if(window.crypto&&!crypto.randomUUID)crypto.randomUUID=function(){var b=crypto.getRandomValues(new Uint8Array(16)),h='',i;" +
  "b[6]=b[6]&15|64;b[8]=b[8]&63|128;for(i=0;i<16;i++){h+=(b[i]+256).toString(16).slice(1);if(i==3||i==5||i==7||i==9)h+='-'}return h};";

/** The script as an element, put first in a guest's page. */
export const SECURE_CONTEXT_SHIM = `<script>${SECURE_CONTEXT_SCRIPT}</script>`;
