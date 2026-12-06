/**
 * ZCode: its plugins come from a plugin marketplace added in the app: the engine gives the steps and, with
 * `agents prepare`, the folder to add, `<home>/agent-plugins/zcode` (it has its own `marketplace.json`).
 *
 * Whether ZCode is here is read from its configuration folder (`~/.zcode`) and its `.app`; where it records an installed
 * plugin is not known (the app is not installed on the machine this was written on), so the plugin is never reported as
 * installed: `detection-unknown` says so.
 */

import { join } from 'node:path';
import { nothingFound, type AgentDriver } from '../driver.ts';
import { prepareSteps, preparedFolder } from './shared.ts';

const TITLE = 'ZCode';

export const zcode: AgentDriver = {
  id: 'zcode',
  title: TITLE,
  method: 'guide',
  bundles: ['ZCode.app', 'Z Code.app'],
  configDir: (ctx) => join(ctx.userHome, '.zcode'),
  wrapper: 'zcode',
  prepare: { manifest: join('.zcode-plugin', 'plugin.json') },
  detect: () => {
    const detection = nothingFound();
    detection.notes.push({ code: 'detection-unknown', args: { title: TITLE } });
    return detection;
  },
  guide: (ctx) => {
    const prepared = preparedFolder(ctx, zcode)!;
    return [
      ...prepareSteps(zcode.id, prepared),
      { code: 'guide-zcode-add-marketplace', args: { path: prepared.path }, path: prepared.path },
      { code: 'guide-zcode-install' },
      { code: 'guide-zcode-grant' },
    ];
  },
};
