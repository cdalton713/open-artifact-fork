/**
 * npm's command shims on Windows. `npm install -g` (and pnpm, Yarn) puts a `<name>.cmd` on the PATH that runs the
 * package's Node.js script (`node <script> %*`), or the `.exe` it ships. Node.js does not start a `.cmd` without a shell
 * (since CVE-2024-27980), and through `cmd.exe` each argument would be parsed twice (by `cmd /c`, then again by the
 * shim's `%*`), so a path with `&`, `%` or `^` in it would break or run something else. The engine reads the shim
 * instead and starts what it runs, without a shell: the arguments reach the program exactly as given.
 *
 * The target is the last `"%dp0%\…"` or `"%~dp0\…"` word on the shim's last line with `%*`, with nothing after it:
 *
 *   npm (cmd-shim 4+)   … & "%_prog%"  "%dp0%\node_modules\@openai\codex\bin\codex.js" %*   (`SET "_prog=node"`)
 *   older npm, Yarn     "%~dp0\node.exe"  "%~dp0\node_modules\…\cli.js" %*   or   node  "%~dp0\…" %*
 *   pnpm                node  "%~dp0\..\@openai\codex\bin\codex.js" %*
 *   a package's binary  "%dp0%\node_modules\…\bin\tool.exe"   %*
 *
 * A script runs with the shim's own `node.exe` (beside it) when there is one, as the shim does, else with the first
 * `node.exe` on the PATH it is given; flags the shim puts before the script (from the script's `#!`) are kept. Any other
 * `.cmd` (another interpreter, a wrapper someone wrote) is not run: `OPEN_ARTIFACTS_<PROGRAM>_BIN` names the program
 * itself.
 */

import { existsSync, readFileSync } from 'node:fs';
import { win32 } from 'node:path';

/** What a shim runs: a Node.js script (with the flags before it), or an `.exe`. */
export type ShimTarget = { kind: 'script'; path: string; nodeArgs: string[] } | { kind: 'exe'; path: string };

/** A program to start instead of the shim, or why there is none. */
export type ShimCommand = { file: string; args: string[] } | { error: string };

/** What reading a shim needs (tests give their own). */
export interface ShimIo {
  readText(path: string): string | null;
  exists(path: string): boolean;
}

const fileIo: ShimIo = {
  readText(path) {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  },
  exists: existsSync,
};

/** The shim's own folder, as cmd-shim and Yarn write it. */
const SHIM_DIR = /^(?:%dp0%|%~dp0)\\?/i;
/** Node.js, the word before the script: `"%_prog%"`, `"%~dp0\node.exe"`, `node`; then the script's flags. */
const NODE_BEFORE = /(?:"%_prog%"|"(?:%dp0%|%~dp0)\\?node\.exe"|(?:^|[\s&(@])node(?:\.exe)?)((?:\s+-[^\s"%!^&|<>()]+)*)\s+$/i;

/** Whether `file` is a batch file (run only as the shim it may be). */
export const isBatchFile = (file: string): boolean => /\.(?:cmd|bat)$/i.test(file);

/** What a shim's text runs, against the shim's folder (`null`: not a shim of a shape read here). */
export function shimTarget(text: string, shimDir: string): ShimTarget | null {
  const line = text
    .split(/\r?\n/)
    .filter((each) => each.includes('%*'))
    .at(-1);
  if (!line) return null;
  const target = [...line.matchAll(/"([^"]*)"/g)].filter((word) => SHIM_DIR.test(word[1]!)).at(-1);
  if (!target || target.index === undefined) return null;
  if (line.slice(target.index + target[0].length).trim() !== '%*') return null;
  const relative = target[1]!.replace(SHIM_DIR, '');
  if (!relative || /[%!"]/.test(relative)) return null;
  const path = win32.join(shimDir, relative);
  const before = line.slice(0, target.index);
  if (/^\s*@?\s*$/.test(before)) return /\.exe$/i.test(relative) ? { kind: 'exe', path } : null;
  const node = NODE_BEFORE.exec(before);
  if (!node) return null;
  // npm's `"%_prog%"` is Node.js only when the script's `#!` said node (`SET "_prog=node"`), not sh or python.
  if (/"%_prog%"/i.test(node[0]) && !/SET\s+"_prog=node"/i.test(text)) return null;
  return { kind: 'script', path, nodeArgs: node[1]!.trim().split(/\s+/).filter(Boolean) };
}

/** The first `node.exe` in a PATH (`PATH`, `Path`: Windows names it either way). */
export function nodeOnPath(env: NodeJS.ProcessEnv, exists: ShimIo['exists']): string | null {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
  for (const entry of String((key && env[key]) ?? '').split(';')) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!dir || !win32.isAbsolute(dir)) continue;
    const candidate = win32.join(dir, 'node.exe');
    if (exists(candidate)) return candidate;
  }
  return null;
}

/** The program to start for shim `file` with `args`, and its arguments (see the file's comment). */
export function shimCommand(file: string, args: readonly string[], env: NodeJS.ProcessEnv, io: ShimIo = fileIo): ShimCommand {
  const text = io.readText(file);
  if (text === null) return { error: `${file} could not be read` };
  const dir = win32.dirname(file);
  const target = shimTarget(text, dir);
  if (!target) return { error: `${file} is not an npm command shim for a Node.js script or an .exe, so it is not run (no shell is used); name the program it runs with OPEN_ARTIFACTS_<PROGRAM>_BIN` };
  if (!io.exists(target.path)) return { error: `${file} runs ${target.path}, which is not there` };
  if (target.kind === 'exe') return { file: target.path, args: [...args] };
  const own = win32.join(dir, 'node.exe');
  const node = io.exists(own) ? own : nodeOnPath(env, io.exists);
  if (!node) return { error: `${file} runs a Node.js script, and no node.exe was found on the PATH` };
  return { file: node, args: [...target.nodeArgs, target.path, ...args] };
}
