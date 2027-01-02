/**
 * Adding a marketplace in two steps (AddMarketplace.tsx), the parts without a DOM: Read asks the daemon what adding the
 * address would add (`marketplaces.add { source, preview: true }`, which writes nothing), and the dialog shows that, or
 * why it could not be read; Add marketplace then adds it (`marketplaces.add { source, as }`) under the name shown.
 *
 * - What the dialog shows under the address ({@link addStateOf}): nothing yet, reading, the marketplace as read, that
 *   it is added already, or why not ({@link failureView}). What was read is for the address it was read at: once the
 *   address is edited it is gone until it is read again.
 * - The name it gets here ({@link nameProblemOf}): checked against the marketplaces listed here and the official name
 *   as it is typed (the daemon refuses a taken one anyway), with a free one to suggest.
 * - The marketplace as read, in a few lines ({@link previewView}): everything its publisher wrote stays text, cut.
 */
import { freeMarketplaceName, MARKETPLACE_NAME, marketplaceSourceText, OFFICIAL_MARKETPLACE, parseMarketplaceSource, type MarketplaceSource, type MarketplaceView } from '@openartifactsai/protocol';
import { entryCard, GALLERY_TEXT_LIMITS, plainText, shortAt, type addPreviewOf, type MarketplaceAddFailure } from './logic.ts';

/** A preview of an add as the page reads it (`addPreviewOf`). */
export type AddPreview = NonNullable<ReturnType<typeof addPreviewOf>>;

/** What the dialog has read, and at which address (as it was typed, trimmed). */
export type AddRead =
  | { status: 'idle' }
  | { status: 'reading'; source: string }
  | { status: 'failed'; source: string; failure: MarketplaceAddFailure; message: string }
  | { status: 'read'; source: string; preview: AddPreview };

/**
 * What the dialog shows under the address for what is typed there now: nothing (`idle`: not read, or edited since),
 * `reading`, the marketplace as read (`preview`), that it is here already (`added`), or why it could not be read.
 */
export type AddState = 'idle' | 'reading' | 'preview' | 'added' | MarketplaceAddFailure;

/** {@link AddState} of what was read, for the address as it is now. */
export function addStateOf(read: AddRead, address: string): AddState {
  if (read.status === 'idle' || read.source !== address.trim()) return 'idle';
  if (read.status === 'reading') return 'reading';
  if (read.status === 'failed') return read.failure;
  return read.preview.added ? 'added' : 'preview';
}

/** The address as typed was read already (well or not): its button reads it again. */
export const readAgain = (read: AddRead, address: string): boolean => (read.status === 'read' || read.status === 'failed') && read.source === address.trim();

/** The name a marketplace read is first offered under: its own, or, when that is taken here, the free one suggested. */
export const initialName = (preview: AddPreview): string => (preview.nameTaken && !preview.added ? preview.nameTaken.suggestion : preview.name);

/** Why the name typed cannot be added under: none typed, not a name, or another marketplace's (which one, and a free one). */
export type NameProblem = { kind: 'empty' } | { kind: 'invalid' } | { kind: 'taken'; name: string; by: string; suggestion: string };

/**
 * What is wrong with adding the marketplace read as `name`, or null: it must be a name ({@link MARKETPLACE_NAME}) no
 * other marketplace listed here has (by `sourceText`, `by`), nor the official one's (unless this is it), nor the one
 * the daemon said is taken (`preview.nameTaken`) or refused since (`refused`, by name: who has it, '' when unknown).
 */
export function nameProblemOf(
  name: string,
  preview: AddPreview,
  markets: ReadonlyArray<Pick<MarketplaceView, 'name' | 'sourceText'>>,
  refused: ReadonlyMap<string, string> = new Map(),
): NameProblem | null {
  const typed = name.trim();
  if (!typed) return { kind: 'empty' };
  if (!MARKETPLACE_NAME.test(typed)) return { kind: 'invalid' };
  const by = holderOf(typed, preview, markets, refused);
  if (by === null) return null;
  const taken = [...markets.map((m) => m.name), ...refused.keys(), ...(preview.nameTaken ? [preview.name] : [])];
  return { kind: 'taken', name: typed, by, suggestion: freeMarketplaceName(typed, preview.marketplace.source, taken) };
}

/** Who has `name` already, for the marketplace read (its source, '' when only the daemon knows); null when it is free. */
function holderOf(name: string, preview: AddPreview, markets: ReadonlyArray<Pick<MarketplaceView, 'name' | 'sourceText'>>, refused: ReadonlyMap<string, string>): string | null {
  const self = preview.marketplace.sourceText;
  if (name === OFFICIAL_MARKETPLACE.name && !preview.marketplace.official) return marketplaceSourceText(OFFICIAL_MARKETPLACE.source);
  const other = markets.find((m) => m.name === name);
  if (other && other.sourceText !== self) return plainText(other.sourceText, 300);
  if (name === preview.name && preview.nameTaken) return preview.nameTaken.by;
  if (refused.has(name)) return refused.get(name) ?? '';
  return null;
}

/** What an entry would be installed by once the marketplace is added as `name`: its first entry's `<slug>@<name>`. */
export const installKeyOf = (preview: AddPreview, name: string): { slug: string | null; name: string } => ({ slug: preview.entries[0]?.slug ?? null, name: name.trim() });

/** The marketplace as read, in a few lines: what the preview card shows. */
export interface PreviewView {
  /** Its title, else its name. */
  title: string;
  official: boolean;
  /** Who it says it is by (its index's `owner`); null when it does not say. */
  publisher: string | null;
  /** Where it is: `owner/repo[/folder]` for GitHub, else its address or folder. */
  place: string;
  /** A GitHub one: its branch, tag or commit as given (null: the repository's default branch). */
  github: boolean;
  ref: string | null;
  /** The commit (GitHub) or digest it was read at, short; null when the daemon did not say. */
  at: string | null;
  description: string | null;
  /** Its first entries (in the page's language): name, the built-in types it is based on, the sites it reaches. */
  entries: Array<{ key: string; slug: string; name: string; base: string[] | null; network: string[] }>;
  /** How many more it lists. */
  more: number;
}

const hostOf = (address: string): string => {
  try {
    return new URL(address).host || address;
  } catch {
    return address;
  }
};

/** {@link PreviewView} of a preview, in `lang`, with at most `max` entries. */
export function previewView(preview: AddPreview, lang: string, max = 8): PreviewView {
  const market = preview.marketplace;
  const source: MarketplaceSource = market.source;
  const github = source.source === 'github';
  return {
    title: market.title || preview.name,
    official: market.official,
    publisher: market.owner?.name ? plainText(market.owner.name, GALLERY_TEXT_LIMITS.author) : null,
    place: plainText(source.source === 'github' ? `${source.repo}${source.path ? `/${source.path}` : ''}` : source.source === 'url' ? source.url : source.path, 300),
    github,
    ref: source.source === 'github' && source.ref ? plainText(source.ref, 80) : null,
    at: market.at ? shortAt(market.at) : null,
    description: market.description,
    entries: preview.entries.slice(0, Math.max(0, max)).map((entry) => {
      const card = entryCard(entry, market, lang);
      return { key: entry.key, slug: entry.slug, name: card.name, base: entry.base, network: [...new Set(entry.network.map(hostOf))] };
    }),
    more: Math.max(0, preview.entries.length - Math.max(0, max)),
  };
}

/** Where an address is read from, for the reading and failure lines: GitHub, an address's host, a folder. */
export function sourceWhere(input: string): { kind: 'github'; repo: string; path: string | null; ref: string | null } | { kind: 'url'; url: string; host: string } | { kind: 'directory'; path: string } | null {
  const source = parseMarketplaceSource(input);
  if (!source) return null;
  if (source.source === 'github') return { kind: 'github', repo: source.repo, path: source.path ?? null, ref: source.ref ?? null };
  if (source.source === 'url') return { kind: 'url', url: source.url, host: hostOf(source.url) };
  return { kind: 'directory', path: source.path };
}

/** The words of a failure, by key (the page's words, `market.*`), and how the dialog shows it ({@link failureView}). */
export interface FailureView {
  state: MarketplaceAddFailure;
  key:
    | 'market.noIndexRepo'
    | 'market.noIndexFolder'
    | 'market.noIndexUrl'
    | 'market.noSourceRepo'
    | 'market.noSourceFolder'
    | 'market.notFound'
    | 'market.notGranted'
    | 'market.unreachable'
    | 'market.timeout'
    | 'market.invalid'
    | 'market.badSource'
    | 'market.failed';
  /** The words' values; `example` is shown in bold, `settings` is a link to Settings → Types. */
  vars: Record<string, string>;
  /** The daemon's own words under the page's, where they help (what is allowed here, what it could not reach). */
  detail: string | null;
  /** `neutral`: nothing wrong with the address (this computer's settings); `danger` otherwise. */
  tone: 'danger' | 'neutral';
  /** The address is what is wrong: the field is marked. */
  badAddress: boolean;
}

/**
 * How the dialog says why `input` could not be read ({@link MarketplaceAddFailure}), with the daemon's `message`:
 * - `no_index`: no marketplace.json there; at a repository's top, the folder that holds it is suggested.
 * - `no_source`: the repository is not there or is private (a single template still installs from a `.zip` file, in
 *   Settings → Types), or the folder is not there.
 * - `not_granted`: this computer's settings (`allowedMarketplaces`) do not allow it; the daemon's words name what is.
 * - the others in plain words, with the daemon's where they help.
 */
export function failureView(failure: MarketplaceAddFailure, input: string, message: string): FailureView {
  const where = sourceWhere(input);
  const detail = plainText(message, GALLERY_TEXT_LIMITS.note) || null;
  const view = (key: FailureView['key'], vars: Record<string, string> = {}, o: Partial<Pick<FailureView, 'detail' | 'tone' | 'badAddress'>> = {}): FailureView => ({
    state: failure,
    key,
    vars,
    detail: o.detail === undefined ? null : o.detail,
    tone: o.tone ?? 'danger',
    badAddress: o.badAddress ?? false,
  });
  const reach = where?.kind === 'github' ? 'GitHub' : where?.kind === 'url' ? where.host : plainText(input, 200);
  switch (failure) {
    case 'no_index':
      if (where?.kind === 'github' && !where.path) return view('market.noIndexRepo', { example: `${where.repo}/templates` }, { badAddress: true });
      if (where?.kind === 'github') return view('market.noIndexFolder', { folder: `${where.repo}/${where.path}` }, { badAddress: true });
      if (where?.kind === 'directory') return view('market.noIndexFolder', { folder: plainText(where.path, 300) }, { badAddress: true });
      if (where?.kind === 'url') return view('market.noIndexUrl', { url: plainText(where.url, 300) }, { badAddress: true });
      return view('market.notFound', { error: detail ?? '' }, { badAddress: true });
    case 'no_source':
      if (where?.kind === 'github') return view('market.noSourceRepo', { repo: `${where.repo}${where.ref ? `#${where.ref}` : ''}` }, { badAddress: true });
      if (where?.kind === 'directory') return view('market.noSourceFolder', { folder: plainText(where.path, 300) }, { badAddress: true });
      return view('market.notFound', { error: detail ?? '' }, { badAddress: true });
    case 'not_found':
      return view('market.notFound', { error: detail ?? '' }, { badAddress: true });
    case 'not_granted':
      return view('market.notGranted', {}, { tone: 'neutral', detail });
    case 'unreachable':
      return view('market.unreachable', { where: reach }, { detail });
    case 'timeout':
      return view('market.timeout', { where: reach }, { detail });
    case 'invalid':
      return view('market.invalid', {}, { detail });
    case 'bad_source':
      return view('market.badSource', {}, { detail, badAddress: true });
    default:
      return view('market.failed', {}, { detail });
  }
}
