/**
 * The daemon's Library API routes the page calls through the host's settings routes (`PageEnv.settings`), each with its
 * method: the settings view's, and the Collections tab's (`collections*`, `COLLECTIONS_ROUTES` in the protocol). A
 * host forwards such a call only when its name is here ({@link settingsRouteOf}), with the method the table gives: the
 * table is the whole of what the page may ask for this way. No DOM, so a host's server side uses it too.
 */

/** Each route the settings view and the Collections tab call (`/api/open-artifacts.<name>`), and its method. */
export const SETTINGS_ROUTES = Object.freeze({
  'models.list': 'GET',
  'models.catalog': 'GET',
  'models.set': 'POST',
  'models.remove': 'POST',
  'models.test': 'POST',
  'grants.list': 'GET',
  'grants.revoke': 'POST',
  'usage.summary': 'GET',
  'runtime.status': 'GET',
  'runtime.check': 'POST',
  'runtime.update': 'POST',
  types: 'GET',
  'types.sites': 'GET',
  'types.new': 'POST',
  'types.enable': 'POST',
  'types.disable': 'POST',
  'types.trust': 'POST',
  'types.preview': 'POST',
  'types.install': 'POST',
  'types.uninstall': 'POST',
  'types.update': 'POST',
  // Settings → Sharing: the sites artifacts are shared to (`SITES_ROUTES` in the protocol).
  sites: 'GET',
  'sites.probe': 'POST',
  'sites.add': 'POST',
  'sites.add.wait': 'POST',
  'sites.add.cancel': 'POST',
  'sites.signin': 'POST',
  'sites.signout': 'POST',
  'sites.remove': 'POST',
  'sites.default': 'POST',
  'sites.settings': 'POST',
  // The Collections tab: the person's collections, their artifacts, and sharing them (`COLLECTIONS_ROUTES`).
  collections: 'GET',
  'collections.get': 'GET',
  'collections.create': 'POST',
  'collections.update': 'POST',
  'collections.delete': 'POST',
  'collections.items': 'POST',
  'collections.share.facts': 'GET',
  'collections.share.status': 'GET',
  'collections.share': 'POST',
  'collections.share.settings': 'POST',
  'collections.share.stop': 'POST',
} as const);

/** A route the settings view or the Collections tab calls. */
export type SettingsRoute = keyof typeof SETTINGS_ROUTES;

/** The route a name is, when it is one of the table's (checked before a host forwards it); else null. */
export function settingsRouteOf(name: unknown): SettingsRoute | null {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(SETTINGS_ROUTES, name) ? (name as SettingsRoute) : null;
}
