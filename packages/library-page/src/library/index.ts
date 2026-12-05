/**
 * `@openartifactsai/library-page/library`: what a host's server and the library page share, with no DOM or React in it.
 * The shapes the page reads and the error a host's route throws (routes.ts), the Library API's answers made into them
 * (shape.ts), the release notes read out of CHANGELOG.md (changelog.ts), how each type's thumbnail is taken
 * (capture.ts), the routes the settings view and the Collections tab may call (settings-routes.ts), and the page's place
 * in an address's hash (page-hash.ts).
 */
export { errorCode, isNewer, latestOf, RouteError, type ArtifactList, type DeleteAnswer, type ImportedArtifact, type OpenAnswer, type PageArtifact, type PageShare, type TypeTile } from './routes.ts';
export { artifactList, deleteAnswer, importedView, openAnswer, pageView, thumbnailStamp, typeTiles } from './shape.ts';
export {
  fetchReleaseNotes,
  inlinePieces,
  parseChangelog,
  releasesBetween,
  repositoryChangelogSources,
  type ChangelogAnswer,
  type Inline,
  type NotesFetch,
  type ReleaseNotes,
} from './changelog.ts';
export { areaScript, captureRecipe, type CaptureRecipe } from './capture.ts';
export { SETTINGS_ROUTES, settingsRouteOf, type SettingsRoute } from './settings-routes.ts';
export { hashOfPlace, placeOfHash, syncPageHash, type PageAddress, type PagePlace, type PagePlaceStore } from './page-hash.ts';
