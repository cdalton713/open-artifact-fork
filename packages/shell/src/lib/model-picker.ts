/**
 * The model picker's logic (`components/ModelPicker.tsx`): moved to the library page's settings logic
 * (`@openartifactsai/library-page/settings`), which the settings view and the Shell share. Re-exported here so the
 * Shell's imports stay as they were.
 */

export {
  EFFORT_LABELS,
  filterModels,
  harnessChoiceOf,
  harnessChoiceSummary,
  harnessDraftOf,
  pickerModels,
  pickerRows,
  tierModelOf,
  TYPED_MODEL,
  typedModelOk,
  type HarnessChoiceDraft,
  type PickerRow,
} from '@openartifactsai/library-page/settings';
