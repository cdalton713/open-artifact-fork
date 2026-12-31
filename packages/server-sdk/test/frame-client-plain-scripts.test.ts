/**
 * The frame client scripts a server sends from source (`clientScriptFromSource` in `src/frame/local.ts`): Node strips
 * the types of each file and joins it with the files it imports into one classic script. A build bundles the same
 * files with esbuild. Joining takes only the plainest imports and exports, so every client file keeps to them.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { clientScriptFromSource } from '../src/frame/local.ts';

const CLIENT_DIR = join(import.meta.dirname, '..', 'src', 'frame', 'client');

/** The files that are loaded with a script tag. */
const CLASSIC_SCRIPTS = ['runtime.ts', 'page.ts', 'print.ts', 'markdown.ts', 'review.ts', 'translate.ts', 'shell.ts', 'sample.ts', 'mcp.ts', 'mcp-shell.ts'];
/** The one a page imports as a module: it may export, and imports nothing. */
const MODULES = ['imports.ts'];

const stripped = (name: string): string => stripTypeScriptTypes(readFileSync(join(CLIENT_DIR, name), 'utf8'), { mode: 'strip' });

describe('frame client files sent from source', () => {
  for (const name of CLASSIC_SCRIPTS) {
    it(`${name} is a classic script once it is joined with what it imports`, () => {
      // Compiled, not run: a classic script refuses `import` and `export` statements when it is parsed.
      assert.doesNotThrow(() => new vm.Script(clientScriptFromSource(join(CLIENT_DIR, name)), { filename: name }));
    });
  }
  for (const name of MODULES) {
    it(`${name} imports types only`, () => {
      // A static import at the start of a line; `import(…)` and `import.meta` are not one.
      assert.doesNotMatch(stripped(name), /^[ \t]*import\s*(?:[\w${*]|['"])/m, `${name} must import types only`);
    });
  }
  it('the files they share export functions, constants and classes where they declare them', () => {
    const shared = readdirSync(CLIENT_DIR, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts') && !name.startsWith('comments-ui') && !MODULES.includes(name));
    for (const name of shared) assert.doesNotMatch(stripped(name), /^export (?!(?:async function|function|const|class)\b)/m, name);
  });
});

describe('joining a client script with what it imports', () => {
  it('runs each file once, after the files it imports, and gives it their exports by name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oa-client-'));
    try {
      writeFileSync(join(dir, 'log.ts'), "export const log: string[] = [];\nlog.push('log');\n");
      writeFileSync(join(dir, 'half.ts'), "import { log } from './log.ts';\nexport interface Half { of: number }\nexport function* halves(n: number): Generator<number> { yield n / 2; }\nexport class Halver { half(n: number): number { return n / 2; } }\nlog.push('half');\n");
      writeFileSync(join(dir, 'main.ts'), "import {\n  halves,\n  Halver as Cutter,\n  type Half,\n} from './half.ts';\nimport { log } from './log.ts';\nconst half: Half = { of: 8 };\nlog.push(String([...halves(half.of)][0]), String(new Cutter().half(6)));\n(globalThis as { seen?: string }).seen = log.join(' ');\n");
      const context = vm.createContext({});
      vm.runInContext(clientScriptFromSource(join(dir, 'main.ts')), context);
      assert.equal(vm.runInContext('seen', context), 'log half 4 3');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('refuses files that import each other', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oa-client-'));
    try {
      writeFileSync(join(dir, 'a.ts'), "import { b } from './b.ts';\nexport const a = 1;\nexport const c = b;\n");
      writeFileSync(join(dir, 'b.ts'), "import { a } from './a.ts';\nexport const b = a;\n");
      assert.throws(() => clientScriptFromSource(join(dir, 'a.ts')), /imports itself through another client file/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
