/**
 * Whether people write 1,5 or 1.5 where a phone is. No browser says which region the keyboard goes by, so the time
 * zone has to: the region that lists it, and how that region writes numbers.
 */

/** Zones whose name changed, with the part a browser's own lists may still have as it was. */
const RENAMED: Record<string, string> = { Kyiv: 'Kiev', Ho_Chi_Minh: 'Saigon', Nuuk: 'Godthab', Faroe: 'Faeroe', 'Argentina/': '' };

/** `locale` absent: as the browser itself writes them. */
export function writesDecimalComma(locale?: string): boolean {
  return new Intl.NumberFormat(locale).formatToParts(1.5).some((part) => part.type === 'decimal' && part.value === ',');
}

/** Every two-letter region code, the ones the person's own languages name first. */
function regionCodes(languages: readonly string[]): string[] {
  const codes = new Set<string>();
  for (const language of languages) {
    try {
      const { region } = new Intl.Locale(language);
      if (region?.length === 2) codes.add(region);
    } catch {
      // not a language tag
    }
  }
  for (let i = 0; i < 26 * 26; i++) codes.add(String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26)));
  return [...codes];
}

type RegionLocale = Intl.Locale & { getTimeZones?: () => string[] | undefined; timeZones?: string[] };
function zonesOf(region: string): string[] {
  const locale: RegionLocale = new Intl.Locale(`und-${region}`);
  return locale.getTimeZones?.() ?? locale.timeZones ?? [];
}

function numberLocale(region: string): string {
  // Numbers in Paraguay go by its Spanish, not by Guaraní, which the region alone stands for.
  if (region === 'PY') return 'es-PY';
  const { language } = new Intl.Locale(`und-${region}`).maximize();
  return `${language}-${region}`;
}

/**
 * Looks for the zone's region: each call goes through `count` more of them and answers whether numbers have a comma
 * there, or null while that is not known. A zone no region lists has none.
 */
export function decimalCommaIn(zone: string, languages: readonly string[]): (count: number) => boolean | null {
  const names = [zone, Object.entries(RENAMED).reduce((name, [now, before]) => name.replace(now, before), zone)];
  const regions = regionCodes(languages);
  let next = 0;
  let answer: boolean | null = null;
  return (count) => {
    for (const end = next + count; answer === null && next < end; next++) {
      const region = regions[next];
      if (region === undefined) answer = false;
      else if (zonesOf(region).some((known) => names.includes(known))) answer = writesDecimalComma(numberLocale(region));
    }
    return answer;
  };
}
