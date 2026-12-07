/**
 * The doc PDF's Chrome (src/docs/chrome.ts) when the Chrome started starts itself again, as Windows does under an
 * elevated parent: the process started exits 0 at once, having printed nothing, and the browser serves DevTools from a
 * process nobody here started.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { findChrome, launchChrome } from '../src/docs/chrome.ts';

const CHROME = findChrome();
const skip = process.platform === 'win32' ? 'the stand-in is a shell script' : CHROME ? false : 'no Chrome here (set OPEN_ARTIFACTS_CHROME)';

/** Browsers (not their helpers) still running on `profile`. */
function browsersOn(profile: string): string[] {
  return execFileSync('ps', ['-A', '-ww', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 64 << 20 })
    .split('\n')
    .filter((line) => line.includes(`--user-data-dir=${profile}`) && !line.includes('--type='));
}

// 2026-12-04: started from an elevated process on Windows, the PDF export failed with "Chrome exited (0)" and left the
// browser running.
it('prints through a Chrome that starts itself again, then ends it and removes its profile', { skip, timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'docs-chrome-relaunch-'));
  const program = join(dir, 'chrome-starts-again');
  writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' "$@" > "$0.switches"\n"${CHROME}" "$@" </dev/null >/dev/null 2>&1 &\nexit 0\n`);
  chmodSync(program, 0o755);
  const profileOf = (): string => (existsSync(program + '.switches') ? /^--user-data-dir=(.+)$/m.exec(readFileSync(program + '.switches', 'utf8'))?.[1] ?? '' : '');
  try {
    const browser = await launchChrome(program);
    try {
      const page = await browser.page();
      await page.navigate('data:text/html,<h1>Field notes</h1>');
      assert.equal(await page.evaluate('document.querySelector("h1").textContent'), 'Field notes');
      const { data } = (await page.send('Page.printToPDF', {})) as { data: string };
      assert.equal(Buffer.from(data, 'base64').subarray(0, 5).toString(), '%PDF-');
    } finally {
      await browser.close();
    }
    const profile = profileOf();
    assert.ok(profile);
    for (let i = 0; i < 100 && (browsersOn(profile).length > 0 || existsSync(profile)); i++) await new Promise((done) => setTimeout(done, 100));
    assert.deepEqual(browsersOn(profile), []);
    assert.equal(existsSync(profile), false);
  } finally {
    // A failed run must not leave its browser behind either.
    const profile = profileOf();
    for (const line of profile ? browsersOn(profile) : []) process.kill(Number(line.trim().split(/\s+/)[0]), 'SIGKILL');
    if (profile) rmSync(profile, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
