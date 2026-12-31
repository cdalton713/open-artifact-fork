/** The modules a page loads on demand (`client/page/modules.ts`), in a vm with a small fake document that loads a script when told to. */
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import vm from 'node:vm';
import { clientScriptFromSource } from '../src/frame/local.ts';

type Command = (message: Record<string, unknown>) => void;
type Start = (env: { errors: string[] }) => Command;
interface FakeScript {
  src: string;
  /** Runs the module's script, then its load event, as a browser does; what the script threw. */
  run(start: Start | null): unknown;
}

const dir = mkdtempSync(join(tmpdir(), 'oa-modules-'));
after(() => rmSync(dir, { recursive: true, force: true }));
// A client script imports what is beside it.
cpSync(join(import.meta.dirname, '..', 'src', 'frame', 'client', 'page'), dir, { recursive: true });
writeFileSync(join(dir, 'entry.ts'), "import { keepEarlyErrors, onDemand } from './modules.ts';\nkeepEarlyErrors();\nwindow.command = onDemand('__slot', '/module.js', true);\n");

function page() {
  const scripts: FakeScript[] = [];
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const win: Record<string, unknown> = {
    addEventListener: (type: string, fn: (event: unknown) => void) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn),
    removeEventListener: (type: string, fn: (event: unknown) => void) => void listeners.get(type)?.delete(fn),
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    location: { origin: 'http://page.test', pathname: '/_f/1/', hash: '' },
    document: {
      createElement: () => {
        const heard = new Map<string, () => void>();
        return { src: '', addEventListener: (type: string, fn: () => void) => void heard.set(type, fn), remove: () => undefined, heard };
      },
      head: {
        append: (script: { src: string; heard: Map<string, () => void> }) => scripts.push({
          src: script.src,
          run: (start) => {
            let threw: unknown;
            const slot = win.__slot as ((start: Start) => void) | undefined;
            try {
              if (start) slot?.(start);
            } catch (error) {
              threw = error;
            }
            script.heard.get(start ? 'load' : 'error')?.();
            return threw;
          },
        }),
      },
    },
  };
  win.window = win;
  win.parent = win;
  vm.runInContext(clientScriptFromSource(join(dir, 'entry.ts')), vm.createContext(win));
  return {
    scripts,
    command: win.command as Command,
    error: (message: string) => {
      for (const fn of listeners.get('error') ?? []) fn({ message });
    },
  };
}
const fails: Start = () => {
  throw new Error('broken start');
};

describe('a page module loaded on demand', () => {
  it('gets the commands that waited for it, and the errors from before it came', () => {
    const p = page();
    const heard: unknown[] = [];
    let early: string[] = [];
    p.error('first');
    p.command({ op: 'a' });
    p.command({ op: 'b' });
    assert.deepEqual(p.scripts.map((s) => s.src), ['/module.js'], 'loaded once');
    p.scripts[0]!.run(({ errors }) => {
      early = [...errors];
      return (m) => void heard.push(m.op);
    });
    p.command({ op: 'c' });
    assert.deepEqual(heard, ['a', 'b', 'c']);
    assert.deepEqual(early, ['first']);
  });

  it('starts again with the next command after a start that threw, and still gets the errors from before', () => {
    const p = page();
    const heard: unknown[] = [];
    let early: string[] = [];
    p.error('first');
    p.command({ op: 'lost' });
    assert.match(String(p.scripts[0]!.run(fails)), /broken start/, 'the page still hears of it');
    p.error('second');
    p.command({ op: 'a' });
    assert.equal(p.scripts.length, 2);
    p.scripts[1]!.run(({ errors }) => {
      early = [...errors];
      return (m) => void heard.push(m.op);
    });
    assert.deepEqual(heard, ['a'], 'what waited for the start that failed is dropped');
    assert.deepEqual(early, ['first', 'second']);
  });

  it('is left alone after 20 starts that threw; a script that did not load does not count', () => {
    const p = page();
    p.command({ op: 'unloaded' });
    p.scripts[0]!.run(null);
    for (let n = 1; n <= 20; n++) {
      p.command({ op: 'again' });
      p.scripts[n]!.run(fails);
    }
    p.command({ op: 'once more' });
    assert.equal(p.scripts.length, 21);
  });
});
