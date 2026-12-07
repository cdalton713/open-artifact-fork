/** Entry point of the Slides editor page. */

// First: values kept under the names from before the rename move to their new keys before any module reads them.
import '@openartifactsai/runtime/legacy-storage';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster, TooltipProvider } from '@openartifactsai/ui';
import { App } from './App.tsx';
import { InlineView } from './components/InlineView.tsx';
import { isInlineView } from './lib/inline-view.ts';
import { addTextScaleMeta } from './lib/text-scale.ts';
import './styles.css';

addTextScaleMeta(document, navigator.userAgent);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TooltipProvider>
      {isInlineView(window) ? <InlineView /> : <App />}
      <Toaster />
    </TooltipProvider>
  </StrictMode>,
);
