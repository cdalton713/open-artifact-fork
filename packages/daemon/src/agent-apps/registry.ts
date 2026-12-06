/**
 * The agent apps `open-artifacts agents` knows, in the order the list shows them.
 *
 * Adding an app is one file and one line:
 *   1. `drivers/<app>.ts` exports an {@link AgentDriver} (see `driver.ts`): its `id` is the app's harness profile name;
 *      `detect` reads the app's files (never its command line); a `cli` app gives its `cli` steps, a `copy` app is
 *      made with `copyDriver` (`drivers/copy.ts`), a `guide` app gives only `guide` steps. A plugin it installs needs a
 *      wrapper in `vendor/agent-plugins/` (`scripts/plugin-wrappers.mjs`, `AGENT_PLUGIN_WRAPPERS`).
 *   2. Its line below.
 * A code it says that is not in `contract.ts`'s `AGENT_CODES` yet goes there, with its English sentence.
 */

import type { AgentDriver } from './driver.ts';
import { antigravity } from './drivers/antigravity.ts';
import { claudeCode } from './drivers/claude-code.ts';
import { codex } from './drivers/codex.ts';
import { copilot } from './drivers/copilot.ts';
import { cursor } from './drivers/cursor.ts';
import { dsh } from './drivers/dsh.ts';
import { grok } from './drivers/grok.ts';

export const AGENT_DRIVERS: readonly AgentDriver[] = [
  claudeCode,
  codex,
  copilot,
  grok,
  cursor,
  antigravity,
  dsh,
];

/** The driver of app `id`, or `null`. */
export const driverOf = (id: string): AgentDriver | null => AGENT_DRIVERS.find((driver) => driver.id === id) ?? null;
