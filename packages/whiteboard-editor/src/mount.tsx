import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { adoptSystemTextSize, ControlLanguage, Toaster, TooltipProvider } from '@openartifactsai/ui';
import { App } from './App.tsx';
import { uiFormat, uiText } from './i18n/locale.ts';
import { guardComposingKeys } from './lib/composing-keys.ts';
import { holdShellCover } from './services/boot.ts';
import { prepareBoardLoad } from './services/load-recovery.ts';
import { boardIsEmbedded } from './services/session.ts';
import { dropLegacyKeys } from './services/storage-scope.ts';
import './styles.css';

adoptSystemTextSize(document);
holdShellCover();
if (boardIsEmbedded()) document.documentElement.dataset.wbInline = '';
guardComposingKeys(window, (target) => target instanceof Element && target.closest('.wb-edit') !== null);
dropLegacyKeys();
void prepareBoardLoad().then(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ControlLanguage.Provider value={{ lang: document.documentElement.lang, uiText, uiFormat }}>
      <TooltipProvider>
        <App />
        <Toaster />
      </TooltipProvider>
    </ControlLanguage.Provider>
  </StrictMode>,
));
