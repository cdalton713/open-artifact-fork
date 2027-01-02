/** Registers client-side spelling and quick-fix checks. */
import './spelling.css';
import { fillSlot } from '../app/slots.ts';
import { addEditorExtension } from '../editor/DocEditor.tsx';
import { SpellingFixCard, SpellingMenuItem } from './FixCard.tsx';
import { spellingPlugin } from './plugin.ts';
import { followReview } from './review.ts';
import { useSuggestMode } from '../suggest/mode.ts';
import { closeFixCard, setBatchCount } from './store.ts';

fillSlot('more', 'spelling', SpellingMenuItem, 93);
fillSlot('layer', 'spelling-card', SpellingFixCard, 35);

addEditorExtension({
  plugins: () => [spellingPlugin()],
});

followReview();

useSuggestMode.subscribe(state => {
  if (!state.suggesting && !state.viewing && !state.finalText) return;
  closeFixCard();
  setBatchCount(null);
});
