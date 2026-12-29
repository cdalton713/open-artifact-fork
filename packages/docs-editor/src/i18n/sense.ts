import { uiText } from '@openartifactsai/ui/language';

/**
 * A word whose English means two things here, or has to agree with what it stands beside (a priority is feminine in
 * Portuguese), is filed once for each, as `<English>|<sense>`. English stays as written.
 */
export function uiSense(text: string, sense: string): string {
  const key = `${text}|${sense}`;
  const said = uiText(key);
  return said === key ? text : said;
}
