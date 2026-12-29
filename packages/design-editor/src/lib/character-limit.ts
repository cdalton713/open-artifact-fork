/** A UTF-16 budget may break between two units of a supplementary character. */
export function characterPrefix(text: string, limit: number): string {
  if (!(limit > 0)) return '';
  if (limit >= text.length) return text;
  const last = Math.trunc(limit) - 1;
  return text.substring(0, (text.codePointAt(last) ?? 0) > 0xffff ? last : last + 1);
}

export function shortLabel(text: string, limit: number): string {
  return text.length <= limit ? text : characterPrefix(text, limit - 1) + '\u2026';
}
