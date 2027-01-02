/** Formulas in the text: `$…$` as it is typed or pasted, and Inline formula in the insert menu, drawn in their line. */
import { addEditorExtension } from '../editor/DocEditor.tsx';
import { setPasteSuggested } from '../suggest/in-doc.ts';
import { formulasPlugin } from './plugin.ts';
import { turnSuggestedPaste } from './turn.ts';
import './formula.css';

addEditorExtension({ plugins: () => [formulasPlugin()] });
setPasteSuggested(turnSuggestedPaste);
