/** Export's parts that run without a DOM (TypeExport.tsx): which types it offers, and the zip's bytes. */
import type { TypeScope } from '@openartifactsai/protocol';

/** What Export zips: a type by its id and where it is kept (`project`: a project's folder, for one of its types). */
export interface ExportTarget {
  id: string;
  title: string;
  scope: TypeScope;
  project?: string;
}

/** Whether a type is the person's own, which Export zips: made here, not built in and not installed. */
export const canExport = (type: { scope: TypeScope; source?: string | null }): boolean =>
  (type.scope === 'user' || type.scope === 'project') && type.source !== 'installed' && type.source !== 'builtin';

/** The zip's bytes from the answer's base64. */
export function zipBytes(base64: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/** The body of `types.pack` for a target, answered as JSON. */
export const packBody = (target: ExportTarget) => ({ id: target.id, as: 'json', scope: target.scope, ...(target.project ? { project: target.project } : {}) });
