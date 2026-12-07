/** Error boundaries accept anything thrown by Node, Electron or a remote process. */
export function errorInfo(error: unknown): { message: string; code?: string; status?: number; preview?: unknown } {
  const value = error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
  return {
    message: typeof value.message === 'string' ? value.message : String(error),
    ...(typeof value.code === 'string' ? { code: value.code } : {}),
    ...(typeof value.status === 'number' ? { status: value.status } : {}),
    ...(value.preview !== undefined ? { preview: value.preview } : {}),
  };
}
/**
 * A failed bridge answer: the error's words and, when it has them, its code (the daemon's `not_found`, …) and what a
 * move would change (`preview`, with `move_preview_required`).
 */
export function failureReply(error: unknown): { ok: false; error: string; code?: string; preview?: unknown } {
  const { message, code, preview } = errorInfo(error);
  return { ok: false, error: message, ...(code ? { code } : {}), ...(preview !== undefined ? { preview } : {}) };
}
export function objectOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
