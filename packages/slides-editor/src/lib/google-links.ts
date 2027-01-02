/** Reading and writing Google Fonts stylesheet links (`css2?family=…`): the families one names and the cuts it asks for. */

/** A cut a link asks for: its weights as [lightest, heaviest], upright or italic. */
export interface LinkedCut {
  span: [number, number];
  italic: boolean;
}

interface LinkedFamily {
  family: string;
  /** Everything after the family's name: `:wght@400;700`, or ''. */
  axes: string;
}

function linkedFamilies(href: string): LinkedFamily[] {
  let query: URLSearchParams;
  try {
    query = new URL(href).searchParams;
  } catch {
    return [];
  }
  return query.getAll('family').map((value) => {
    const colon = value.indexOf(':');
    return colon < 0 ? { family: value.trim(), axes: '' } : { family: value.slice(0, colon).trim(), axes: value.slice(colon) };
  });
}

const named = (href: string, family: string): LinkedFamily | undefined => linkedFamilies(href).find((one) => one.family.toLowerCase() === family.trim().toLowerCase());

/** The cuts a link asks for of `family`; empty when the link does not name it or its axes cannot be read. */
export function linkedCuts(href: string, family: string): LinkedCut[] {
  const linked = named(href, family);
  if (!linked) return [];
  if (!linked.axes) return [{ span: [400, 400], italic: false }];
  const [names = '', values = ''] = linked.axes.slice(1).split('@');
  const axes = names.split(',');
  const cuts: LinkedCut[] = [];
  for (const tuple of values.split(';')) {
    const at = (axis: string): string | undefined => tuple.split(',')[axes.indexOf(axis)];
    const [low = NaN, high = low] = (at('wght') ?? '400').split('..').map(Number);
    if (!Number.isFinite(low) || !Number.isFinite(high)) return [];
    cuts.push({ span: [Math.min(low, high), Math.max(low, high)], italic: at('ital') === '1' });
  }
  return cuts;
}

/** A link to `family` alone, with the cuts `href` asks for of it; null when `href` does not name it. */
export function singleFamilyLink(href: string, family: string): string | null {
  const linked = named(href, family);
  if (!linked || !/^(?::[A-Za-z0-9,.;@-]+)?$/.test(linked.axes)) return null;
  return `https://fonts.googleapis.com/css2?family=${linked.family.replace(/ +/g, '+')}${linked.axes}&display=swap`;
}
