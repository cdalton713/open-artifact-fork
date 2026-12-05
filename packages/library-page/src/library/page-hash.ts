/**
 * The page's place in an address's hash, both ways: `#settings/<section>` (and `#settings`, `#models`) for the settings
 * view, `#collections` for the Collections tab's grid and `#collections/<id>` for one collection, and no hash for the
 * library. {@link syncPageHash} keeps a page store and the address in step for a host whose page has an address of its
 * own (the daemon's home page): leaving the library adds one history entry, so the browser's Back returns to it; moving
 * between tabs, sections and collections changes that entry. No DOM: the host hands in its address.
 */

/** Where the page is: the settings view at a section (`''`: the first), or the Collections tab (`''`: the grid), or neither (the library). */
export interface PagePlace {
  settings: string | null;
  collection: string | null;
}

const decode = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return '';
  }
};

/** The place a hash names; both null for any other hash (the library). */
export function placeOfHash(hash: string): PagePlace {
  const name = hash.replace(/^#/, '');
  if (name === 'models') return { settings: 'models', collection: null };
  if (name === 'settings' || name === 'settings/') return { settings: '', collection: null };
  if (name.startsWith('settings/')) return { settings: decode(name.slice('settings/'.length)), collection: null };
  if (name === 'collections' || name === 'collections/') return { settings: null, collection: '' };
  if (name.startsWith('collections/')) return { settings: null, collection: decode(name.slice('collections/'.length)) };
  return { settings: null, collection: null };
}

/** The hash of a place; `''` for the library. The settings view wins when both are named. */
export function hashOfPlace(place: PagePlace): string {
  if (place.settings !== null) return place.settings ? `#settings/${encodeURIComponent(place.settings)}` : '#settings';
  if (place.collection !== null) return place.collection ? `#collections/${encodeURIComponent(place.collection)}` : '#collections';
  return '';
}

const isLibrary = (place: PagePlace): boolean => place.settings === null && place.collection === null;

/** The page's address as {@link syncPageHash} reads and writes it (the same shape as the daemon home page's `browserAddress`). */
export interface PageAddress {
  /** The hash now, `#…` or `''`. */
  hash(): string;
  /** Whether this history entry is one the page added when it left the library (Back returns to the library). */
  pushed(): boolean;
  /** Adds a history entry at `hash`, marked as the page's own. */
  push(hash: string): void;
  /** Changes this entry's hash (`''`: none), keeping its mark. */
  replace(hash: string): void;
  back(): void;
  /** Calls `changed` when the address moves without the page (Back, Forward, a typed or linked hash); returns a stop. */
  listen(changed: () => void): () => void;
}

/** The part of the page's store {@link syncPageHash} keeps in step (`createPageStore`'s). */
export interface PagePlaceStore {
  getState(): PagePlace & {
    openSettings(section?: string): void;
    closeSettings(): void;
    openCollections(id?: string): void;
    closeCollections(): void;
  };
  subscribe(listener: (state: PagePlace, previous: PagePlace) => void): () => void;
}

/**
 * Keeps the page's place and the address in step, both ways: a hash that names a settings section or a collection
 * opens it, the place on screen shows in the hash, and leaving the library adds a history entry so the browser's Back
 * returns to the library. Going back to the library goes back over that entry (or, on an address that opened the
 * page somewhere else, drops the hash). Works at any path: only the hash changes. Returns a stop.
 */
export function syncPageHash(store: PagePlaceStore, address: PageAddress): () => void {
  // Gone back over the page's entry: the address is the browser's to change until it says so.
  let goingBack = false;
  const placeOf = (state: PagePlace): PagePlace => ({ settings: state.settings, collection: state.settings !== null ? null : state.collection });
  const toAddress = () => {
    if (goingBack) return;
    const want = placeOf(store.getState());
    const hash = address.hash() === '#' ? '' : address.hash();
    const shown = placeOfHash(hash);
    if (isLibrary(want)) {
      if (isLibrary(shown)) return;
      if (address.pushed()) {
        goingBack = true;
        address.back();
      } else address.replace('');
      return;
    }
    const next = hashOfPlace(want);
    if (next === hash) return;
    if (isLibrary(shown)) address.push(next);
    else address.replace(next);
  };
  const fromAddress = () => {
    const asked = placeOfHash(address.hash());
    const state = store.getState();
    if (asked.settings !== null) {
      if (asked.settings !== state.settings) state.openSettings(asked.settings || undefined);
    } else if (asked.collection !== null) {
      if (state.settings !== null || asked.collection !== state.collection) state.openCollections(asked.collection || undefined);
    } else {
      if (state.settings !== null) state.closeSettings();
      if (store.getState().collection !== null) store.getState().closeCollections();
    }
  };
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.settings !== previous.settings || state.collection !== previous.collection) toAddress();
  });
  const unlisten = address.listen(() => {
    if (goingBack) {
      // Back where the page left the library: the store says what is on screen now (the person may have left it again).
      goingBack = false;
      toAddress();
    } else fromAddress();
  });
  fromAddress();
  return () => {
    unsubscribe();
    unlisten();
  };
}
