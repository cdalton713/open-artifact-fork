/**
 * What a web page cannot do: run a program, read a computer's folders. The browser build points the Node modules only
 * a computer's providers use (Speech SDK: `node:child_process`, `node:fs`, `node:module`, `node:os`, `node:url`) here.
 * Nothing reaches them there: such a provider says it cannot run in a page (`MediaProvider.browser`), and the page asks
 * it for nothing.
 */

const no = (what: string): never => {
  throw new Error(`${what} is not available in a web page.`);
};

export const spawn = (): never => no('Running a program');
export const existsSync = (): boolean => false;
export const mkdirSync = (): never => no('A folder');
export const createRequire = (): never => no('Loading a package');
export const homedir = (): string => '/';
export const pathToFileURL = (path: string): URL => new URL(`file://${path}`);
export const fileURLToPath = (url: string | URL): string => new URL(String(url)).pathname;
export default { spawn, existsSync, mkdirSync, createRequire, homedir, pathToFileURL, fileURLToPath };
