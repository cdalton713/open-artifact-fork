/** Entry point of the Slides editor page. */

import './older-browsers.ts';
// Then values kept under the names from before the rename move to their new keys before any other module reads them.
import '@openartifactsai/runtime/legacy-storage';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { adoptSystemTextSize, Toaster, TooltipProvider, ControlLanguage } from '@openartifactsai/ui';
import { App } from './App.tsx';
import { uiFormat, uiText } from './i18n/locale.ts';
import { InlineView } from './components/InlineView.tsx';
import { keepEmbedInput, shellOrigin } from '@openartifactsai/runtime';
import { deckSurface } from './lib/inline-view.ts';
import { watchCard } from './services/card-surface.ts';
import { ThumbnailView } from './components/ThumbnailView.tsx';
import { addTextScaleMeta } from './lib/text-scale.ts';
import './styles.css';

addTextScaleMeta(document, navigator.userAgent);
const surface = deckSurface(window.parent !== window, !!shellOrigin(), location.hash,
  new URLSearchParams(location.search).get('open_artifacts_card'), document.documentElement.hasAttribute('data-frame-capture'));
if (surface === 'editor') watchCard();
// A show around the card counts its first step before the deck has loaded.
if (surface === 'inline') keepEmbedInput();
if (surface !== 'thumbnail') adoptSystemTextSize(document);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ControlLanguage value={{ uiText, uiFormat, lang: document.documentElement.lang }}>
      <TooltipProvider>
        {surface === 'thumbnail' ? <ThumbnailView /> : surface === 'inline' ? <InlineView /> : <App />}
        <Toaster />
      </TooltipProvider>
    </ControlLanguage>
  </StrictMode>,
);
