/** Writing in the text: addresses that become links, a selection beside a table, and what a phone's keyboard needs. */
import { browserSplit } from '../editor/browser-split.ts';
import { composeOver } from '../editor/compose-over.ts';
import { addEditorExtension } from '../editor/DocEditor.tsx';
import { selectByTables } from '../editor/select-by-tables.ts';
import { touchKeyboard } from '../editor/touch-keyboard.ts';
import { typedLinks } from '../editor/typed-links.ts';
import { retypedLinks } from '../editor/retyped-links.ts';
import { suggestingNow } from '../suggest/mode.ts';

addEditorExtension({
  plugins: () => [typedLinks(suggestingNow), retypedLinks(suggestingNow), selectByTables(), browserSplit(), composeOver(suggestingNow, navigator.userAgent), ...touchKeyboard(navigator)],
});
