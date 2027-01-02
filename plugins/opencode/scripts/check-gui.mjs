import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Script } from 'node:vm';

/** Desktop reads these files directly. Check both the workspace and the staged package. */
export function checkGui(folder) {
  const read = name => readFileSync(join(folder, name), 'utf8');
  const pkg = JSON.parse(read('package.json'));
  if (pkg.exports['./gui-experimental'] !== './gui/plugin.toml' || !pkg.files.includes('gui')) {
    throw new Error('opencode-open-artifacts must ship gui/ and export its plugin.toml');
  }
  if (!/^entry\s*=\s*"init\.js"\s*$/m.test(read('gui/plugin.toml'))) throw new Error('Expected the OpenCode Desktop entry init.js');
  new Script(read('gui/init.js'), { filename: 'gui/init.js' });
  for (const locale of ['en', 'zh']) {
    const messages = JSON.parse(read('gui/locales/' + locale + '.json'));
    for (const key of ['library', 'library.description', 'library.unavailable']) {
      if (!messages[key]) throw new Error('Missing OpenCode Desktop translation ' + locale + '/' + key);
    }
  }
}
