/**
 * What was typed in a small box over the page (a link's address, a picture's alt text) and neither saved nor given up:
 * a click elsewhere closes the box, and opened on the same thing again it shows what was typed. In memory only.
 */

/** How many boxes' drafts are kept; past that the one typed in longest ago goes. */
export const DRAFTS_KEPT = 32;

export class UnsavedDrafts<T> {
  private readonly kept = new Map<string, T>();

  get(key: string | null): T | undefined {
    return key === null ? undefined : this.kept.get(key);
  }

  keep(key: string | null, draft: T): void {
    if (key === null) return;
    this.kept.delete(key);
    this.kept.set(key, draft);
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= DRAFTS_KEPT) break;
      this.kept.delete(oldest);
    }
  }

  drop(key: string | null): void {
    if (key !== null) this.kept.delete(key);
  }
}

export interface LinkDraft {
  address: string;
  /** Pasted rather than typed, so it is not searched for among the headings and tabs. */
  pasted: boolean;
}

/** The link box's drafts, by {@link linkDraftKey}. */
export const linkDrafts = new UnsavedDrafts<LinkDraft>();
/** The alt text box's drafts, by {@link altDraftKey}. */
export const altDrafts = new UnsavedDrafts<string>();

/** The words a link box is open on: where they stand in their block (`from`, `to`), what they say and link to. */
export interface LinkPlace {
  doc: string | undefined;
  block: string | null | undefined;
  from: number;
  to: number;
  href: string;
  text: string;
}

export function linkDraftKey({ doc, block, from, to, href, text }: LinkPlace): string | null {
  return doc && block ? JSON.stringify([doc, block, from, to, href, text]) : null;
}

export function altDraftKey({ doc, block, picture, alt }: { doc: string | undefined; block: string | null | undefined; picture: unknown; alt: string }): string | null {
  return doc && block ? JSON.stringify([doc, block, picture, alt]) : null;
}
