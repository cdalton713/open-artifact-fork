/**
 * Grok Bot (xAI's app whose Bots work on cloud computers; Grok Build, the `grok` command line, is `grok.ts`): the person
 * gives a Bot the ZIP `agents prepare` writes, `<home>/agent-plugins/grok-bot/open-artifacts-grok-bot.zip`, and the Bot
 * saves the skill in it as a private skill, which all their Bots then have. Either the message names the ZIP's path and
 * the Bot copies the file ({@link GROK_BOT_PATH_PROMPT}; Desktop opens Grok Bot with it), or the person attaches the ZIP
 * ({@link GROK_BOT_PROMPT}). The skill has the Bot run Open Artifacts on this computer, with npx (`grok-bot-package.ts`).
 *
 * A Bot copies files from under the person's home folder only, links followed (hidden folders are no exception), so the
 * first way is not given for an Open Artifacts home elsewhere ({@link botCanCopy}).
 *
 * Private skills are kept with the person's account, not in a file here, so whether a Bot has the skill is never known:
 * `detection-unknown` says so. The app is found by its `.app` (bundle id `com.anysphere.sand`) or its folder,
 * `~/.grokbot`; nothing in that folder is read. Seen in Grok Bot 1.10.0 on macOS.
 */

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { GROK_BOT_ZIP_NAME, writeGrokBotZip } from '../../grok-bot-package.ts';
import { realInside } from '../../paths.ts';
import { GROK_BOT_PATH_PROMPT, GROK_BOT_PROMPT } from '../contract.ts';
import { nothingFound, type AgentDriver } from '../driver.ts';
import { prepareSteps, preparedFolder, readPreparedZip } from './shared.ts';

const TITLE = 'Grok Bot';

/** Whether a Bot can copy the file at `path`, which may not be made yet: the nearest folder that is there tells. */
function botCanCopy(userHome: string, path: string): boolean {
  let at = path;
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  return realInside(userHome, at);
}

export const grokBot: AgentDriver = {
  id: 'grok-bot',
  title: TITLE,
  method: 'guide',
  bundles: ['Grok Bot.app'],
  configDir: (ctx) => join(ctx.userHome, '.grokbot'),
  wrapper: 'grok-bot',
  prepare: {
    manifest: 'plugin.json',
    read: (dir) => readPreparedZip(join(dir, GROK_BOT_ZIP_NAME)),
    zip: { name: GROK_BOT_ZIP_NAME, write: writeGrokBotZip },
  },
  detect: () => {
    const detection = nothingFound();
    detection.notes.push({ code: 'detection-unknown', args: { title: TITLE } });
    return detection;
  },
  guide: (ctx) => {
    const prepared = preparedFolder(ctx, grokBot)!;
    const { path } = prepared;
    return [
      ...prepareSteps(grokBot.id, prepared),
      ...(botCanCopy(ctx.userHome, path) ? [{ code: 'guide-grok-bot-send' as const, args: { path }, command: GROK_BOT_PATH_PROMPT.replace('{path}', () => path) }] : []),
      { code: 'guide-grok-bot-attach', args: { path }, path },
      { code: 'guide-grok-bot-prompt', command: GROK_BOT_PROMPT },
      { code: 'guide-grok-bot-computer' },
      { code: 'guide-grok-bot-use' },
      { code: 'guide-grok-bot-comments' },
      { code: 'guide-grok-bot-update', args: { path } },
      { code: 'guide-grok-bot-remove' },
    ];
  },
};
