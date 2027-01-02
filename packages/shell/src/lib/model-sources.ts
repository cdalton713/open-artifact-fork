/**
 * The add-a-model-source form's logic: moved to the library page's settings logic
 * (`@openartifactsai/library-page/settings`), which the settings view and the Shell's consent dialog share. Re-exported
 * here so the Shell's imports stay as they were.
 */

export {
  draftOfView,
  draftProblem,
  emptyDraft,
  ENV_KEY_PATTERN,
  hostOf,
  isHttpAddress,
  keyKeptWords,
  sentences,
  keyStays,
  modelOptions,
  newSourceKey,
  providerConfigOf,
  redactKey,
  saveRequestOf,
  saveSource,
  savedKeyText,
  SOURCE_KIND_LABELS,
  SOURCE_KINDS,
  sourceKeyOf,
  testRequestOf,
  withKind,
  type EditedSource,
  type SavedSource,
  type SourceDraft,
} from '@openartifactsai/library-page/settings';
