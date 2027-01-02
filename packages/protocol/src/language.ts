/**
 * A language as an app, an address or a browser names it: a BCP 47 tag (`zh-Hans`, `pt-BR`, `ko`). Small on purpose:
 * the Shell's script that watches the app load is built with it.
 */

/** More than a language, a script, a region and a variant need. */
const MAX_LANGUAGE_TAG = 35;

/**
 * The tag in its usual spelling (`zh_hans` is `zh-Hans`), without the extensions some systems add (`-u-ca-gregory`);
 * `undefined` for anything that names no language.
 */
export function languageTagOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_LANGUAGE_TAG) return undefined;
  try {
    const tag = new Intl.Locale(value.trim().replaceAll('_', '-')).baseName;
    return /^(?!und\b)[a-z]{2,3}(-|$)/.test(tag) ? tag : undefined;
  } catch {
    return undefined;
  }
}

/** Whether two tags name one language to a reader: `zh-CN` and `zh-Hans` do, `en` and `en-GB` too, `es-ES` and `es-419` do not. */
export function sameLanguage(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    const [one, other] = [new Intl.Locale(a), new Intl.Locale(b)];
    const [full, otherFull] = [one.maximize(), other.maximize()];
    if (full.language !== otherFull.language || full.script !== otherFull.script) return false;
    return !one.region || !other.region || one.region === other.region;
  } catch {
    return false;
  }
}

/** The address with the page's language on it (`lang`), or as it is when `language` names none or the address does not parse. */
export function withLanguage(url: string, language: string | null | undefined): string {
  const tag = languageTagOf(language);
  if (!tag) return url;
  try {
    const address = new URL(url);
    address.searchParams.set('lang', tag);
    return address.href;
  } catch {
    return url;
  }
}
