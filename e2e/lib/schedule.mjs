// How e2e/run.mjs orders its suites and how many run at once. Pure, but for the file the last run's times are kept in.
import fs from 'node:fs';
import path from 'node:path';

/**
 * Seconds the longest suites took on a full run, for a checkout that has no times of its own yet. Only the order counts:
 * a suite that starts last and runs on alone is time nothing else fills.
 */
export const FIRST_GUESS = {
  slides: 330, design: 320, 'design-2': 300, 'design-3': 320, 'design-system': 300, whiteboard: 300, 'whiteboard-2': 300, data: 250, 'slides-5': 240,
  docs: 250, 'docs-2': 250, 'docs-3': 250, motion: 230, 'motion-2': 230, 'host-exports': 220, sheets: 190, 'slides-6': 180, 'cloudflare-link': 160,
  'cloudflare-local-copies': 160, 'host-local-copies': 150, 'type-packages': 120, 'slides-7': 115, 'slides-8': 110, 'cloudflare-idle': 95, 'cloudflare-hibernation': 90, 'cloudflare-hub': 85, 'slides-2': 80,
};
/** What a suite nobody has timed counts as, seconds. */
const UNKNOWN = 40;

/**
 * The most suites of a kind at once. A `wrangler dev` is a Node process, an esbuild and a workerd with every Durable
 * Object in it: with more than four starting together they mostly wait for one another, and lose ports to one another.
 */
export const LIMITS = [{ name: 'wrangler', of: /^cloudflare/, most: 4 }];

/**
 * How many suites run at once: two for every three cores and one for every 3 GB of memory, 2 at least and 12 at most. A
 * suite is a test process, a server and a Chrome (about 2 GB together), and most of its time it waits for one of them;
 * past two thirds of the cores the waits grow as fast as the run shrinks.
 */
export const defaultConcurrency = (cores, bytes = Infinity) => Math.max(2, Math.min(12, Math.floor((cores * 2) / 3), Math.floor(bytes / (3 * 2 ** 30))));

/** `suites`, the longest first by `seconds` (then by name). */
export function longestFirst(suites, seconds = {}) {
  const cost = (suite) => seconds[suite] ?? FIRST_GUESS[suite] ?? UNKNOWN;
  return suites.toSorted((a, b) => cost(b) - cost(a) || a.localeCompare(b));
}

/**
 * Runs `start(suite)` for every suite, `concurrency` at once, in order, but a suite of a kind that has its `most` running
 * waits while those after it go ahead. Resolves once all have ended.
 */
export async function runAll(suites, concurrency, start, limits = LIMITS) {
  const waiting = [...suites];
  const running = new Set();
  const free = (suite) => limits.every(({ of, most }) => !of.test(suite) || [...running].filter((s) => of.test(s)).length < most);
  await new Promise((resolve, reject) => {
    const next = () => {
      if (!waiting.length && !running.size) return resolve();
      while (running.size < concurrency) {
        const at = waiting.findIndex(free);
        if (at < 0) return;
        const [suite] = waiting.splice(at, 1);
        running.add(suite);
        Promise.resolve(start(suite)).then(() => {
          running.delete(suite);
          next();
        }, reject);
      }
    };
    next();
  });
}

/** The seconds each suite took when it last ran whole in this checkout, `{}` when none did. */
export function readTimes(file) {
  try {
    const times = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Object.fromEntries(Object.entries(times).filter(([, s]) => Number.isFinite(s) && s >= 0));
  } catch {
    return {};
  }
}

/** Keeps `times` beside those already in `file`. Not being able to costs the next run its order, no more. */
export function keepTimes(file, times) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ ...readTimes(file), ...times }, null, 1)}\n`);
  } catch {}
}
