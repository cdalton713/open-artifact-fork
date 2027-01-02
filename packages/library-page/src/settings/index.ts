/**
 * The settings view and what a host builds its own sections with. The view's logic without React is
 * `@openartifactsai/library-page/settings` (logic/index.ts); its words are in `@openartifactsai/library-page/words`.
 */
export {
  DEFAULT_SETTINGS_SECTIONS,
  SettingsView,
  type HostSettingsSection,
  type SettingsSectionEntry,
  type SettingsViewProps,
  type SharedSettingsSection,
} from './SettingsView.tsx';
/**
 * Settings → Sharing's pieces a host shows on its own: the add-site dialog, the approval box of a sign-in and the wait
 * for it (Desktop's site switcher).
 */
export { AddSiteDialog, ApprovalBox, waitForApproval, type AddSiteDone, type SignIn } from './SharingSection.tsx';
/** A host's own sections use these blocks, so they look like the shared ones. */
export { SettingsTypeIcon } from './TypesSection.tsx';
export {
  SettingsButton,
  SettingsGroup,
  SettingsNote,
  SettingsRow,
  SettingsSegmented,
  SettingsSelect,
  SettingsSwitch,
  type SettingsChoice,
} from './primitives.tsx';
