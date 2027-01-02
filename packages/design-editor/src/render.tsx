import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { adoptSystemTextSize, Toaster, TooltipProvider } from '@openartifactsai/ui';
import { App } from './App.tsx';
import './styles.css';

adoptSystemTextSize(document);
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TooltipProvider>
      <App />
      <Toaster />
    </TooltipProvider>
  </StrictMode>,
);
