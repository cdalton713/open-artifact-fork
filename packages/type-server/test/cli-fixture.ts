/**
 * The types' command line, run in this process as a shell runs it: `main(argv)`, what it printed and the code it ended
 * with. A test file that imports this one runs in a process of its own (`ISOLATION_HAZARD` in scripts/run-tests.mjs), so
 * the variables set here stay set until it ends.
 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTypeServer, main, type TypeName, type TypeServer } from '../src/index.ts';

export interface CliAnswer {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Keeps the command line off what is on this computer: its state folder is under `dir`, so no running server answers
 * its calls, its connectors are those of `<dir>/connectors.json` (none until a test writes it), and it lists no design
 * systems beside the folders it is given.
 */
export function useOwnState(dir: string): void {
  delete process.env.OPEN_ARTIFACTS_DESIGN_SYSTEMS;
  process.env.OPEN_ARTIFACTS_TYPE_SERVER_HOME = join(dir, 'state');
  process.env.OPEN_ARTIFACTS_CONNECTORS = join(dir, 'connectors.json');
  process.env.OPEN_ARTIFACTS_USER = 'Ada';
}

/** Runs one command and gives what it printed. One at a time: two at once would share their output. */
export async function runCli(...argv: string[]): Promise<CliAnswer> {
  const answer: CliAnswer = { code: -1, stdout: '', stderr: '' };
  const kept = { stdout: process.stdout.write, stderr: process.stderr.write };
  for (const name of ['stdout', 'stderr'] as const) {
    process[name].write = function (this: NodeJS.WriteStream, chunk: string | Uint8Array, ...rest: unknown[]): boolean {
      // The command line prints text; the test runner's own reports are bytes, and go where they were going.
      if (typeof chunk !== 'string') return Reflect.apply(kept[name], this, [chunk, ...rest]) as boolean;
      answer[name] += chunk;
      const done = rest.at(-1);
      if (typeof done === 'function') done();
      return true;
    } as typeof process.stdout.write;
  }
  try {
    answer.code = await main(argv);
  } finally {
    process.stdout.write = kept.stdout;
    process.stderr.write = kept.stderr;
  }
  return answer;
}

/** Runs one command that must end with 0 and gives the JSON it printed. */
export async function cliJson<T = Record<string, unknown>>(...argv: string[]): Promise<T> {
  const { code, stdout, stderr } = await runCli(...argv);
  assert.equal(code, 0, `${argv.slice(0, 2).join(' ')} ended with ${code}: ${stderr || stdout}`);
  return JSON.parse(stdout) as T;
}

/**
 * Starts a server of `types` in this process and records it as the running one, so `open` and the calls after it go
 * through it, as they do through the server `open` starts by itself. {@link useOwnState} comes first.
 */
export async function serveCli(dir: string, types: TypeName[]): Promise<{ server: TypeServer; secret: string }> {
  const assetsDir = join(dir, 'assets');
  for (const type of types) {
    await mkdir(join(assetsDir, 'editors', type), { recursive: true });
    await writeFile(join(assetsDir, 'editors', type, 'index.html'), `<!doctype html><title>${type}</title>`);
  }
  await writeFile(join(assetsDir, 'support.js'), '/* runtime */');
  const secret = 'test-secret';
  const server = createTypeServer({ assetsDir, types, secret, idleMs: 0, viewerName: 'Ada', downloadsDir: join(dir, 'downloads') });
  const url = await server.listen();
  await mkdir(join(dir, 'state'), { recursive: true });
  await writeFile(join(dir, 'state', 'server.json'), JSON.stringify({ pid: process.pid, url, secret, version: 1 }));
  return { server, secret };
}
