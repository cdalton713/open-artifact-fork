/**
 * The doc's tabs: the picker in the page's top left card, the list beside the text, the delete dialog, deleted tabs and their
 * restore, files dropped on the doc imported as tabs, and going to a mentioned tab by its chip.
 */
import { NodeSelection } from 'prosemirror-state';
import { provideAction } from '../app/actions.ts';
import { fillSlot } from '../app/slots.ts';
import { addEditorExtension } from '../editor/DocEditor.tsx';
import { currentView } from '../editor/format.ts';
import { openTab } from './actions.ts';
import { chippedTab, tabChipPlugin } from './chips.ts';
import { DeletedTabsDialog } from './DeletedTabsDialog.tsx';
import { DeleteTabDialog } from './DeleteTabDialog.tsx';
import { DropImportTarget, dropImportPlugin } from './drop-import.ts';
import { TabPicker } from './TabPicker.tsx';
import { TabsAside } from './TabsAside.tsx';

fillSlot('pageBar', 'tabs-picker', TabPicker, 0);
fillSlot('aside', 'tabs-aside', TabsAside, 0);
fillSlot('overlay', 'tabs-delete', DeleteTabDialog, 0);
fillSlot('overlay', 'tabs-deleted', DeletedTabsDialog, 0);
fillSlot('overlay', 'tabs-drop-import', DropImportTarget, 0);
// Ahead of the pictures' drop (features.ts loads tabs first): a dropped document is imported, pictures go on to them.
addEditorExtension({ plugins: () => [dropImportPlugin(), tabChipPlugin()] });

provideAction('openReference', () => {
  const selection = currentView()?.state.selection;
  const tab = selection instanceof NodeSelection ? chippedTab(selection.node) : null;
  if (!tab) return false;
  openTab(tab);
  return true;
});
