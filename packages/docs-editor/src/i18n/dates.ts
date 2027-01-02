import { uiLocale } from '@openartifactsai/ui/language';

/** The locale to write dates and numbers in: the page's language, else (`undefined`) the browser's own. */
export const dateLocale = (): string | undefined => uiLocale('') || undefined;
