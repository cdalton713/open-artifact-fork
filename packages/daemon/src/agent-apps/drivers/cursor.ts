/**
 * Cursor: loads every folder of `~/.cursor/plugins/local/` as a plugin (no registry); its manifest is
 * `.cursor-plugin/plugin.json`. A new or replaced plugin loads after Developer: Reload Window.
 */

import { join } from 'node:path';
import { copyDriver } from './copy.ts';

export const cursor = copyDriver({
  id: 'cursor',
  title: 'Cursor',
  bundles: ['Cursor.app'],
  configDir: (ctx) => join(ctx.userHome, '.cursor'),
  plugins: (ctx) => join(ctx.userHome, '.cursor', 'plugins', 'local'),
  wrapper: 'cursor',
  manifest: join('.cursor-plugin', 'plugin.json'),
  next: ['cursor-reload'],
});
