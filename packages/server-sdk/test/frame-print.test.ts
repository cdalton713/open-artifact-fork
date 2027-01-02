/** Printing a page: the sheets it is printed on, and what the frame's shell does from the command to the dialog's end. */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { sizeOnPaper, type PageOnPaper } from '../src/frame/client/print/paper.ts';
import { FramePrint, printedHeight, sheetRules, type PrintHost } from '../src/frame/client/shell/print.ts';
import { CONTENT, HERE, innerShell, json, turns, type Shell } from './inner-shell-vm.ts';

const upright = { isLandscape: false };
const lying = { isLandscape: true };

describe('the sheets of a print', () => {
  it('are as wide as the frame and as high as the page says, with a margin around', () => {
    const rules = sheetRules({ h: 2400.2, page: 799.5 }, 1000.4)!;
    assert.ok(rules.startsWith('@page{size:1065px 864px;margin:32px}'), rules);
    assert.match(rules, /iframe\[data-printing\]\{display:block;height:2400px!important\}/);
  });

  it('are as wide as paper in the shell\'s own print, and without a margin when the page goes to the edge', () => {
    assert.match(sheetRules({ h: 2000, page: 1000 }, 700, upright)!, /^@page\{size:880px 1064px;margin:32px\}/);
    assert.match(sheetRules({ h: 1600, page: 800, bleed: true }, 700, lying)!, /^@page\{size:1056px 800px;margin:0px\}/);
    assert.match(sheetRules({ h: 1600, page: 800, bleed: true }, 700)!, /margin:32px/, 'only on paper');
  });

  it('are the paper in the printer for a page in one piece', () => {
    assert.match(sheetRules({ h: 3000, page: 3000 }, 700, upright)!, /^@media print/);
    assert.match(sheetRules({ h: 3000, page: 3000 }, 700, lying)!, /^@page\{size:landscape\}@media print/);
    assert.match(sheetRules({ h: 3000, page: 3000, bleed: true }, 700, upright)!, /^@page\{margin:0\}@media print/);
  });

  it('are at most 500, of a page of at most 500,000 pixels', () => {
    assert.match(sheetRules({ h: 9e9, page: 10 }, 936)!, /^@page\{size:1000px 1064px;margin:32px\}.*height:499999px/);
  });

  it('are none without a size', () => {
    for (const answer of [{}, { h: 0, page: 0 }, { h: 'high', page: 10 }]) assert.equal(sheetRules(answer, 700, upright), null, JSON.stringify(answer));
    assert.equal(sheetRules({ h: 100, page: 100 }, 0), null);
  });

  it('from the browser\'s menu, the frame is as high as the page and never less than it is', () => {
    assert.deepEqual([printedHeight(4800.4, 700), printedHeight(300, 700), printedHeight(9e9, 700), printedHeight('4800', 700), printedHeight(-1, 700)], [4800, 700, 500_000, 0, 0]);
  });
});

describe('the size a page answers', () => {
  const plain: PageOnPaper = { height: 900, sheet: 900, paper: 1056, isPlain: true, isMarginless: false, endsWithin: undefined, openHeight: 0, hasRoundedWidth: false };

  it('is its height and that of its sheets', () => {
    assert.deepEqual(sizeOnPaper(plain), { h: 900, page: 900 });
    assert.deepEqual(sizeOnPaper({ ...plain, height: 1800, sheet: 600 }), { h: 1800, page: 600 });
  });

  it('has room to spare where heights are rounded on the way to the printer', () => {
    assert.deepEqual(sizeOnPaper({ ...plain, hasRoundedWidth: true }), { h: 940, page: 940 });
    assert.deepEqual(sizeOnPaper({ ...plain, isPlain: false, hasRoundedWidth: true }), { h: 900, page: 900 });
  });

  it('is what its folded panels take once they open', () => {
    assert.deepEqual(sizeOnPaper({ ...plain, openHeight: 1300 }), { h: 1300, page: 1300 });
  });

  it('goes to the edge of the paper for a page that wants no margins, in whole sheets or on less than one', () => {
    assert.deepEqual(sizeOnPaper({ ...plain, isMarginless: true }), { h: 900, page: 900, bleed: true });
    assert.deepEqual(sizeOnPaper({ ...plain, isMarginless: true, height: 1500, sheet: 1500 }), { h: 1500, page: 1500 });
    assert.deepEqual(sizeOnPaper({ ...plain, isMarginless: true, height: 1500, sheet: 1500, endsWithin: 1056 }), { h: 1056, page: 1056, bleed: true });
    assert.deepEqual(sizeOnPaper({ ...plain, isMarginless: true, height: 2112, sheet: 1056 }), { h: 2112, page: 1056, bleed: true });
  });
});

/** The shell's document as far as a print touches it. */
class ShellPage extends EventTarget {
  readonly styles: { textContent: string; remove(): void }[] = [];
  readonly dataset: Record<string, string> = {};
  readonly sent: Record<string, unknown>[] = [];
  readonly ended: string[] = [];
  mayExport = true;
  prints = 0;
  /** What `window.print` does here. */
  dialog: () => void = () => void this.dispatchEvent(new Event('beforeprint'));
  readonly print: FramePrint;

  constructor() {
    super();
    const host: PrintHost = {
      frame: () => ({ dataset: this.dataset, getBoundingClientRect: () => ({ width: 700 }) }),
      toPage: (message) => void this.sent.push(message),
      command: (command) => void this.sent.push(command),
      mayExport: () => Promise.resolve(this.mayExport),
      opened: (request) => void this.ended.push(`${request} opened`),
      ended: (request, how) => void this.ended.push(`${request} ${how}`),
    };
    this.print = new FramePrint(host);
  }

  get css(): string {
    return this.styles.map(({ textContent }) => textContent).join('');
  }
}

describe('a print of the frame', () => {
  let shell: ShellPage;
  /** Lets promises settle while time stands still. */
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  let globals = new Map<string, PropertyDescriptor | undefined>();
  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout'] });
    shell = new ShellPage();
    const made = shell;
    const style = () => {
      const element = { textContent: '', remove: () => void made.styles.splice(made.styles.indexOf(element), 1) };
      return element;
    };
    const stands: Record<string, unknown> = {
      document: { readyState: 'complete', createElement: style, head: { append: (element: ReturnType<typeof style>) => void made.styles.push(element) } },
      window: { print: () => (made.prints++, made.dialog()) },
      addEventListener: made.addEventListener.bind(made),
    };
    globals = new Map(Object.keys(stands).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    for (const [name, value] of Object.entries(stands)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  });
  afterEach(() => {
    mock.timers.reset();
    for (const [name, was] of globals) {
      if (was) Object.defineProperty(globalThis, name, was);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  it('makes the frame as wide as the paper, prints what the page answers, and tells it when the dialog is closed', async () => {
    shell.print.start('one');
    assert.deepEqual(shell.sent, [{ plain: true, cmd: 'export', format: 'print', request: 'one', sender: 'viewer' }]);
    assert.equal(shell.print.isBusy, true);
    shell.print.answered({ request: 'one', narrow: true, landscape: true });
    assert.match(shell.css, /^#stage iframe\[data-printing\]\{width:1056px!important/);
    shell.print.answered({ request: 'other', h: 5, page: 5 });
    shell.print.answered({ request: 'one', h: 1600, page: 800 });
    await settle();
    assert.equal(shell.prints, 1);
    // From now on the frame has the width of the paper only in the print.
    assert.match(shell.css, /^@page\{size:1120px 864px;margin:32px\}@media print\{.*\}@media print\{#stage iframe\[data-printing\]\{width:1056px/);
    assert.deepEqual(shell.ended, ['one opened']);
    mock.timers.tick(20_000);
    shell.dispatchEvent(new Event('afterprint'));
    assert.deepEqual(shell.sent.at(-1), { __frame_print_done: true, printed: true });
    assert.deepEqual([shell.ended, shell.css, shell.dataset], [['one opened', 'one done'], '', {}]);
  });

  it('prints the page as it stands when it is not laid out in three seconds', async () => {
    shell.print.start('one');
    mock.timers.tick(2999);
    await settle();
    assert.equal(shell.prints, 0);
    mock.timers.tick(1);
    await settle();
    assert.equal(shell.prints, 1);
    assert.equal(shell.css, '');
    assert.deepEqual(shell.sent.at(-1), { __frame_print_done: true, printed: false });
    shell.print.answered({ request: 'one', h: 1600, page: 800 });
    shell.dispatchEvent(new Event('afterprint'));
    assert.equal(shell.sent.length, 2, 'the page is told once');
    assert.deepEqual(shell.ended, ['one opened', 'one done']);
  });

  it('waits a minute for a page that prints itself, and then prints nothing', async () => {
    shell.print.start('one', { interactive: true, variant: 'a4' });
    assert.deepEqual(shell.sent, [{ interactive: true, variant: 'a4', cmd: 'export', format: 'print', request: 'one', sender: 'viewer' }]);
    shell.print.answered({ request: 'one', narrow: true });
    assert.equal(shell.css, '', 'it is printed as wide as it is');
    mock.timers.tick(60_000);
    await settle();
    assert.deepEqual([shell.prints, shell.ended], [0, ['one failed']]);
    shell.print.start('two', {});
    shell.print.answered({ request: 'two', h: 0, page: 0 });
    await settle();
    assert.deepEqual([shell.prints, shell.ended.at(-1)], [0, 'two failed'], 'it says no size');
  });

  it('prints nothing for a person who may not export any more', async () => {
    shell.mayExport = false;
    shell.print.start('one');
    shell.print.answered({ request: 'one', h: 100, page: 100 });
    await settle();
    assert.deepEqual([shell.prints, shell.ended, shell.sent.at(-1)], [0, ['one declined'], { __frame_print_done: true, printed: false }]);
  });

  it('knows when no dialog opened', async () => {
    shell.dialog = () => undefined;
    shell.print.start('one');
    shell.print.answered({ request: 'one', h: 100, page: 100 });
    await settle();
    mock.timers.tick(1000);
    assert.deepEqual([shell.prints, shell.ended, shell.css], [1, ['one blocked'], '']);
    // A browser without the events, whose `print()` returned once the dialog was closed.
    shell.dialog = () => {
      for (const from = performance.now(); performance.now() - from < 510; );
    };
    shell.print.start('two');
    shell.print.answered({ request: 'two', h: 100, page: 100 });
    await settle();
    mock.timers.tick(1000);
    assert.deepEqual([shell.ended.at(-1), shell.sent.at(-1)], ['two done', { __frame_print_done: true, printed: true }]);
  });

  it('ends for the next one, and as done once its dialog was open', async () => {
    shell.print.start('one');
    shell.print.answered({ request: 'one', h: 100, page: 100 });
    await settle();
    shell.print.end(false, 'failed');
    assert.deepEqual(shell.ended, ['one opened', 'one done']);
    shell.print.start('two');
    shell.print.start('three');
    shell.dispatchEvent(new Event('afterprint'));
    assert.deepEqual(shell.ended.slice(2), ['two done'], 'the events of the print before are not heard any more');
    assert.equal(shell.print.has('three'), true);
  });
});

describe('the print shortcut in the frame\'s shell', () => {
  const report = (shell: Shell): { prints?: boolean } => shell.toOuter.findLast((m) => m.openArtifacts === 'chrome_report')?.report ?? {};
  /** Whether the page hands the key over, by what it was told last. */
  const wants = (shell: Shell): boolean => {
    const said = shell.toPage.findLast((m) => m.__frame_init || m.__frame_host_keys);
    const keys: { id: string }[] = said?.__frame_host_keys ?? said?.__frame_init.hostKeys ?? [];
    return keys.some(({ id }) => id === 'print');
  };
  const connected = async (...shell: Parameters<typeof innerShell>): Promise<Shell> => {
    const made = await innerShell(...shell);
    made.page({ __frame_connect: true });
    await turns();
    return made;
  };
  /** The prints that the page was asked to lay itself out for. */
  const commands = (shell: Shell): unknown[] => shell.toPage.filter((m) => m.__frame_chrome_cmd === true && m.format === 'print').map((m) => m.plain);

  it('prints the page, pressed in it with its focus', async () => {
    const shell = await connected({}, { outer: true, session: { canExport: true } });
    assert.equal(wants(shell), true);
    assert.equal(report(shell).prints, true);
    shell.focusFrame(false);
    shell.page({ __frame_host_key: true, id: 'print' });
    assert.deepEqual(commands(shell), [], 'the page has no focus');
    shell.focusFrame(true);
    shell.page({ __frame_host_key: true, id: 'print' });
    assert.deepEqual(commands(shell), [true]);
  });

  it('prints the page, pressed in the outer Shell', async () => {
    const shell = await connected({}, { outer: true, session: { canExport: true } });
    shell.outer({ openArtifacts: 'chrome_cmd', cmd: 'print' });
    assert.deepEqual(commands(shell), [true]);
  });

  it('is the browser\'s where the person may not export, and in an embed', async () => {
    const viewer = await connected({}, { outer: true, session: { canExport: false } });
    assert.deepEqual([wants(viewer), report(viewer).prints], [false, false]);
    viewer.outer({ openArtifacts: 'chrome_cmd', cmd: 'print' });
    assert.deepEqual(commands(viewer), []);
    const card = await connected({}, { outer: true, query: { open_artifacts_embed: '1' }, session: { canExport: true } });
    assert.equal(wants(card), false);
  });

  it('follows the owner turning exports off and on', async () => {
    let canExport = true;
    const base = { id: 'art_x', title: 'Notes', key: null, ver: 'v1', contract: '0.2.92', contentOrigin: CONTENT, shellOrigin: HERE, brokerGen: 3, grants: [], stubs: {}, configs: {}, capabilities: {}, flags: {}, readyTimeoutS: 60, me: { id: 'u', name: 'Me', avatarUrl: null, color: '#000' }, comments: { available: false, count: 0 }, agent: { available: false, name: null } };
    const shell = await connected({ session: () => json({ ...base, canExport }) }, { outer: true });
    assert.equal(wants(shell), true);
    canExport = false;
    // The Share panel's export asks for the permission again.
    shell.outer({ openArtifacts: 'chrome_cmd', cmd: 'export_format', request: 'abcdefghijklmnop1', format: 'print' });
    await turns();
    assert.deepEqual([wants(shell), report(shell).prints], [false, false]);
  });

  it('passes on how tall the page is', async () => {
    const shell = await connected({}, { outer: true });
    shell.frames()[0].clientHeight = 700;
    shell.page({ __frame_page_height: 4800.2 });
    shell.page({ __frame_page_height: 'tall' });
    assert.deepEqual(shell.toOuter.filter((m) => m.openArtifacts === 'page_height').map((m) => m.height), [4800]);
  });
});
