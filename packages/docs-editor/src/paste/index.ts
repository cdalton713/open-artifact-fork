/** Pasting: Markdown as blocks, addresses and signs as looks, an address over words, and the 1 MB limit on one paste. */
import { fillSlot } from '../app/slots.ts';
import { addEditorExtension } from '../editor/DocEditor.tsx';
import { suggestingNow } from '../suggest/mode.ts';
import { showNotice } from '../suggest/store.ts';
import { addressPastePlugin } from './address.ts';
import { filledCells } from './filled-cells.ts';
import { pasteLanding } from './landing.ts';
import { MarkdownOffer } from './MarkdownOffer.tsx';
import { markdownOffers } from './offer.ts';
import { pastePlugin, tooLargeWords } from './paste.ts';
import { pastedWords } from './words.ts';

addEditorExtension({
  plugins: () => [
    pastePlugin(textFits => showNotice(tooLargeWords(textFits)), suggestingNow),
    markdownOffers(),
    pastedWords(suggestingNow),
    pasteLanding(suggestingNow),
    addressPastePlugin(suggestingNow),
    filledCells(),
  ],
});
fillSlot('layer', 'markdown-offer', MarkdownOffer, 32);
