const LAST_CHARACTER = 0x10ffff;
const ITEM = /^u\+(?:(?<from>[\da-f]{1,6})(?:-(?<to>[\da-f]{1,6}))?|(?=.{1,6}$)(?<head>[\da-f]*)(?<any>\?+))$/i;

function isCharacterSpan(item: string): boolean {
  const parts: Partial<Record<string, string>> | undefined = ITEM.exec(item)?.groups;
  if (!parts) return false;
  const { from, to = from, head = '', any = '' } = parts;
  const first = parseInt(from ?? head + '0'.repeat(any.length), 16);
  const last = parseInt(to ?? head + 'f'.repeat(any.length), 16);
  return first <= last && last <= LAST_CHARACTER;
}

/** The characters a font file is for, in the form of CSS `unicode-range`; undefined for anything CSS would not read. */
export function characterRange(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const items = value.split(',').map((item) => item.trim());
  return items.every(isCharacterSpan) ? items.join(', ') : undefined;
}
