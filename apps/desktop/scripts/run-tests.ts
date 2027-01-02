/**
 * Runs Desktop development tests (`apps/desktop/test/*.test.ts`):
 * - Non-Electron unit/logic tests run in parallel first.
 * - Electron UI tests run serially (`--test-concurrency=1`), each with its own profile and port.
 *
 * Pass `--unit` or `--electron` to run only one group.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const testDir = join(root, 'test');
const ELECTRON_PATTERN = /from\s+['"]\.\/lib\/app(?:\.ts)?['"]|\b(?:launchApp|launchDesktop|DesktopApp)\b/;

const all = readdirSync(testDir)
  .filter((name) => name.endsWith('.test.ts'))
  .sort()
  .map((name) => join('test', name));

const unit: string[] = [];
const electron: string[] = [];
for (const rel of all) {
  const src = readFileSync(join(root, rel), 'utf8');
  if (ELECTRON_PATTERN.test(src)) electron.push(rel);
  else unit.push(rel);
}

const args = new Set(process.argv.slice(2));
const runUnit = !args.has('--electron');
const runElectron = !args.has('--unit');

function runFiles(label: string, files: string[], concurrency?: number): number {
  if (!files.length) return 0;
  console.log(`\n# desktop ${label}: ${files.length} files${concurrency ? ` (concurrency ${concurrency})` : ' (parallel)'}`);
  const testArgs = ['--test', ...(concurrency ? [`--test-concurrency=${concurrency}`] : []), ...files];
  const result = spawnSync(process.execPath, testArgs, { cwd: root, stdio: 'inherit' });
  return result.status ?? 1;
}

let status = 0;
if (runUnit) status ||= runFiles('unit', unit);
if (status === 0 && runElectron) status ||= runFiles('electron', electron, 1);
process.exit(status);
