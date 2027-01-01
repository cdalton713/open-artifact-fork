import type { RuntimeTree } from '../packages/daemon/src/runtime-delta-build.ts';

export function stagedPackage(dir: string): { tree: RuntimeTree; size: number };
export function describePackage(dir: string, tree: RuntimeTree, fields: Record<string, unknown>): { openArtifacts: Record<string, unknown>; [field: string]: unknown };
