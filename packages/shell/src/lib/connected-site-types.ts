/**
 * The types on the sites this computer is connected to (`GET types.sites`): moved to the library page's settings logic
 * (`@openartifactsai/library-page/settings`), which Settings → Types draws. Re-exported here so the Shell's imports
 * stay as they were.
 */

export {
  siteTypeOffer,
  typePageLink,
  typesSitesOf,
  type InstallingRequest,
  type TypesSite,
  type TypesSitesResponse,
  type TypesSiteType,
} from '@openartifactsai/library-page/settings';
