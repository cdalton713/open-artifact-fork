/**
 * Imported first by the `open-artifacts` entry, before any module reads a variable: each `OPEN_ARTIFACT_*` that is set
 * (from before 0.23: an older adapter, launcher or shell profile) also counts under its new name, `OPEN_ARTIFACTS_*`.
 */
import { adoptLegacyEnv } from '@openartifactsai/harness-kit/legacy';

adoptLegacyEnv();
