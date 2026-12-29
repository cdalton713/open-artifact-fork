/**
 * `@openartifactsai/library-page/library`: what a host's server and the library page share, with no DOM or React in it.
 * The shapes the page reads and the error a host's route throws (routes.ts), the Library API's answers made into them
 * (shape.ts), the release notes read out of CHANGELOG.md (changelog.ts), how each type's thumbnail is taken
 * (capture.ts), the routes the settings view may call (settings-routes.ts), and those a folder of this computer's library
 * calls for its suggestions and its sharing (folder-routes.ts).
 */
export { errorCode, errorPreview, errorReason, isNewer, latestOf, movePreview, RouteError, type ArtifactList, type DeleteAnswer, type FolderList, type ImportedArtifact, type OpenAnswer, type PageArtifact, type PageFolder, type PageShare, type TypeTile } from './routes.ts';
export { artifactList, deleteAnswer, folderList, importedView, openAnswer, pageView, thumbnailStamp, typeTiles } from './shape.ts';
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
export { almostEmptyPicture, areaScript, captureRecipe, flatPicture, shownScript, type CaptureRecipe } from './capture.ts';
export { SETTINGS_ROUTES, settingsRouteOf, type SettingsRoute } from './settings-routes.ts';
export { startedCreateBody, startFileRoute, startFileUploads, type StartedWith, type StartFileLike } from './start.ts';
export { FOLDER_ROUTES, folderRouteOf, type FolderRoute } from './folder-routes.ts';
