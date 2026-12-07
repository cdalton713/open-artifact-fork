/**
 * Antigravity: loads the folders of `~/.gemini/config/plugins/` as plugins; its manifest is `plugin.json` at the
 * folder's root. Its `config.json` lists only the plugins of its marketplace, so a copied folder needs no entry. A new
 * or replaced plugin loads after a restart, and its first tool call asks for permission once.
 */

import { join } from 'node:path';
import { copyDriver } from './copy.ts';

export const antigravity = copyDriver({
  id: 'antigravity',
  title: 'Antigravity',
  bundles: ['Antigravity.app'],
  configDir: (ctx) => join(ctx.userHome, '.gemini', 'config'),
  plugins: (ctx) => join(ctx.userHome, '.gemini', 'config', 'plugins'),
  wrapper: 'antigravity',
  manifest: 'plugin.json',
  next: ['antigravity-restart', 'antigravity-allow-tools'],
});
