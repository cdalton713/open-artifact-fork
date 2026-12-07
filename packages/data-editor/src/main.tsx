/** Entry point of the Data editor page: starts the editor and renders it at once (it shows its own opening state). */

// First: values kept under the names from before the rename move to their new keys before any module reads them.
import '@openartifactsai/runtime/legacy-storage';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster, TooltipProvider } from '@openartifactsai/ui';
import { App } from './App.tsx';
import { bootDataApp } from './app/start.ts';
import './styles.css';

const root = document.getElementById('root');
if (root === null) throw new Error('missing #root');

bootDataApp();
createRoot(root).render(
  <StrictMode>
    <TooltipProvider>
      <App />
      <Toaster />
    </TooltipProvider>
  </StrictMode>,
);
