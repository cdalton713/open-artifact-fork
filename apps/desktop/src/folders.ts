/**
 * Where a new artifact made in the app goes.
 *
 * Without the app's setting the daemon decides (`artifacts.create` with no `folder`):
 * `<homeWorkspace>/<artifactsDir>/<slug of the title>`, `-2`, `-3`… when that folder exists and is not empty, with
 * `homeWorkspace` (default `~/OpenArtifacts`, or `~/OpenArtifact`, its name before 0.23, when only that one exists; a
 * development or test run's own `<home>-workspace`) and `artifactsDir`
 * (default `artifacts`) from the Open Artifacts home's `settings.json`.
 *
 * With the setting (`artifactsFolder`, a folder the person chose) the app passes `folder` itself. The daemon takes a
 * `folder` as the artifact's own folder, as it is (it adds no `-2`), so the app makes the same name the daemon would:
 * `<chosen>/<slug of the title>`, then `-2`, `-3`… past a folder that exists and is not empty.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { defaultHomeWorkspace } from '@openartifactsai/harness-kit/legacy';
import { expandHome } from './profile.ts';

/** A folder name from a title, as the daemon makes one (daemon `store.ts` `slugify`). */
export function slugify(text: unknown) {
  const slug = String(text ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9一-鿿]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'artifact';
}

const taken = (dir: string) => {
  try {
    return existsSync(dir) && readdirSync(dir).length > 0;
  } catch {
    return true;
  }
};

/** The folder for a new artifact titled `title` under `base`. */
export function newArtifactFolder(base: string, title: string) {
  const slug = slugify(title);
  let root = join(base, slug);
  for (let i = 2; taken(root); i++) root = join(base, `${slug}-${i}`);
  return root;
}

/**
 * The daemon's own default folder for new artifacts, for showing (`settings.json` of the Open Artifacts home).
 * `workspace`: the Open Artifacts folder the app gives its daemon when the file names none (a guarded run's
 * `<home>-workspace`, `profile.ts`); null, the daemon's default: `~/OpenArtifacts`, or the folder from before 0.23,
 * `~/OpenArtifact`, when only that one exists (harness-kit's `defaultHomeWorkspace`, as the daemon decides it).
 */
export function libraryDefaultFolder(home: string, { workspace = null, userHome = homedir() }: { workspace?: string | null; userHome?: string } = {}) {
  let saved: { homeWorkspace?: unknown; artifactsDir?: unknown } = {};
  try {
    saved = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')) ?? {};
  } catch {
    // The defaults.
  }
  const folder = typeof saved.homeWorkspace === 'string' && saved.homeWorkspace ? saved.homeWorkspace : (workspace ?? defaultHomeWorkspace(userHome));
  const dir = typeof saved.artifactsDir === 'string' && saved.artifactsDir ? saved.artifactsDir : 'artifacts';
  return join(expandHome(folder, userHome), dir);
}
