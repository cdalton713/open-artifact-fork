/**
 * The app's entry (bundled into out/main.mjs): an artifact installed as an app carries
 * `Contents/Resources/artifact-app.json` in its package and runs as that one artifact's app (`artifact-app.ts`);
 * any other start, the desktop app's own package and every development run, is the desktop app (`main.ts`), as it
 * always was. Both are bundled in; only the one chosen runs. The old names of our variables are adopted first
 * (`legacy-env.ts`). The desktop app is waited for: when it throws as it loads, whoever imported this file is told, which
 * is how a code pack that does not start is found out (`boot.ts`).
 */
import './legacy-env.ts';
import { app } from 'electron';
import { readArtifactApp } from './profile.ts';

const found = readArtifactApp(process.resourcesPath, { packaged: app.isPackaged });
if (found) void import('./artifact-app.ts').then((artifactApp) => artifactApp.run(found));
else await import('./main.ts');
