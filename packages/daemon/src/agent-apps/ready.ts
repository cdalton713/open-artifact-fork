/**
 * Whether the agent app of a harness has Open Artifacts, read from the app's own files (its driver's `detect`) and the
 * skills folders: asked before an app is offered to open with a message that needs it (`app-links.ts`). It runs no
 * program. The engine's own answer, with versions and what to do, is `agents list` (`engine.ts`).
 */

import { dirname, resolve } from 'node:path';
import { harnessProfile } from '../harness-profiles.ts';
import { appHome } from '../nudge.ts';
import { samePath } from '../paths.ts';
import { defaultContext, expandTilde, type AgentsContext } from './context.ts';
import type { SkillInstall } from './contract.ts';
import { AGENT_DRIVERS } from './registry.ts';
import { findSkills } from './skills.ts';

/** This computer's context; under a test's `$OPEN_ARTIFACTS_APP_HOME` the apps' own folder variables do not count. */
const appsContext = (): AgentsContext => defaultContext({ userHome: appHome(), ...(process.env.OPEN_ARTIFACTS_APP_HOME ? { env: {} } : {}) });

/**
 * Whether `harness`'s app has the plugin (turned on) or can read a copy of the skill; `null` when that cannot be told:
 * an app without a driver, or one whose files cannot be read. A copy the person put in a project counts as one it can
 * read, since which project a conversation opens in is not known.
 */
export function hasOpenArtifacts(harness: string, ctx: AgentsContext = appsContext()): boolean | null {
  const driver = AGENT_DRIVERS.find((one) => one.id === harness);
  if (!driver) return null;
  try {
    const { current, legacy, registrationUnknown } = driver.detect(ctx);
    if ([current, legacy].some((plugin) => plugin && !plugin.disabled && !plugin.leftover && !plugin.dangling)) return true;
    const { title, skillsDir } = harnessProfile(harness);
    const dir = skillsDir ? resolve(expandTilde(ctx, skillsDir)) : null;
    // `~/.agents/skills` counts for the apps that read it: those whose own folder it is, or that name none.
    const reads = (skill: SkillInstall): boolean => skill.scope === 'project' || !dir || samePath(dirname(skill.path), dir);
    if (findSkills(ctx, [{ name: harness, title: title || harness, ...(skillsDir ? { skillsDir } : {}) }]).some(reads)) return true;
    return registrationUnknown ? null : false;
  } catch {
    return null;
  }
}
