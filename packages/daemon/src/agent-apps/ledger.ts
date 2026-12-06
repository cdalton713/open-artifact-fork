/**
 * `<home>/agent-plugins/installs.json`: what the `agents` command installed, so the list knows its own work (a skill
 * copy in a project folder is found only here) and whoever reads it later knows when and how.
 *
 *   { "version": 1,
 *     "apps":   { "<app>": { "version", "method", "path", "at" } },
 *     "skills": [ { "path", "form", "scope", "version", "at", "cli"?, "project"? } ] }
 *
 * Read by the list (a missing or broken file is an empty one); written only by an action.
 */

import { agentInstallsOf, writeJson } from '../paths.ts';
import type { AgentMethod, SkillInstall } from './contract.ts';
import type { AgentsContext } from './context.ts';
import { readJsonFile, record, text } from './files.ts';

/** One app's record. */
export interface LedgerApp {
  version: string;
  method: AgentMethod;
  path: string;
  at: string;
}

/** One skill copy's record (`cli`: the command a light copy's SKILL.md runs; `project`: a project copy's project). */
export interface LedgerSkill {
  path: string;
  form: SkillInstall['form'];
  scope: SkillInstall['scope'];
  version: string;
  at: string;
  cli?: string;
  project?: string;
}

/** The file. */
export interface Ledger {
  version: 1;
  apps: Record<string, LedgerApp>;
  skills: LedgerSkill[];
}

/** The ledger (an empty one when there is none). */
export function readLedger(ctx: AgentsContext): Ledger {
  const value = record(readJsonFile(agentInstallsOf(ctx.home)));
  const apps: Record<string, LedgerApp> = {};
  for (const [id, entry] of Object.entries(record(value?.apps) ?? {})) {
    const app = record(entry);
    const path = text(app?.path);
    if (!app || !path) continue;
    apps[id] = { version: text(app.version) ?? '', method: (text(app.method) ?? 'cli') as AgentMethod, path, at: text(app.at) ?? '' };
  }
  const skills: LedgerSkill[] = [];
  for (const entry of Array.isArray(value?.skills) ? value.skills : []) {
    const skill = record(entry);
    const path = text(skill?.path);
    if (!skill || !path) continue;
    skills.push({
      path,
      form: skill.form === 'light' ? 'light' : 'full',
      scope: skill.scope === 'project' ? 'project' : 'global',
      version: text(skill.version) ?? '',
      at: text(skill.at) ?? '',
      ...(text(skill.cli) ? { cli: text(skill.cli)! } : {}),
      ...(text(skill.project) ? { project: text(skill.project)! } : {}),
    });
  }
  return { version: 1, apps, skills };
}

/** Changes the ledger and writes it. */
export function updateLedger(ctx: AgentsContext, change: (ledger: Ledger) => void): void {
  const ledger = readLedger(ctx);
  change(ledger);
  writeJson(agentInstallsOf(ctx.home), ledger);
}
