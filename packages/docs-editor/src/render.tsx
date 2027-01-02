/** Draws the Docs editor. Loaded once the page's language is, as the modules below make words as they load. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Announcer } from '@openartifactsai/editor-kit/react';
import { ControlLanguage, Toaster, TooltipProvider } from '@openartifactsai/ui';
import { uiFormat, uiLocale, uiText } from '@openartifactsai/ui/language';
import { App } from './App.tsx';
import { bootDocsApp } from './app/start.ts';
import './features.ts';

export function render(root: HTMLElement): void {
  void bootDocsApp();
  createRoot(root).render(
    <StrictMode>
      <ControlLanguage.Provider value={{ uiText, uiFormat, lang: uiLocale() }}>
        <TooltipProvider>
          <App />
          <Toaster />
          <Announcer />
        </TooltipProvider>
      </ControlLanguage.Provider>
    </StrictMode>,
  );
}
