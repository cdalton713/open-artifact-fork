/**
 * Imported first by the app's entry (`start.ts`), before any module reads a variable: each `OPEN_ARTIFACT_*` that is
 * set (from before 0.23: a launcher, a shell profile or a script written then) also counts under its new name,
 * `OPEN_ARTIFACTS_*`, for the desktop app and for an artifact installed as an app alike.
 */
import { adoptLegacyEnv } from '@openartifactsai/harness-kit/legacy';

adoptLegacyEnv();
