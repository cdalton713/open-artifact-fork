/**
 * Entry of `support.js`, the board runtime loaded by every artboard.
 *
 * Besides starting the board, it shares its React as `window.React` and
 * `window.ReactDOM`. A design-system bundle loaded after `support.js`
 * (`<script src="./ds/<folder>/components/bundle.js">`) builds its components
 * with that same React, so `<x-import>` can render them: two copies of React
 * in one tree break hooks.
 */

import { respectMotion } from '@openartifactsai/ui/svg-motion';
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import { prepareBrowser } from '../browser-features.ts';
import { listenForPreview } from './preview.ts';
import { startBoardRuntime } from './board.tsx';

declare global {
  interface Window {
    React?: unknown;
    ReactDOM?: unknown;
    __dcRuntimeMode?: 'draft';
  }
}

prepareBrowser();
window.React ??= React;
window.ReactDOM ??= ReactDOM;

const preview = document.documentElement.hasAttribute('data-board-preview') || window.__dcRuntimeMode === 'draft';
if (preview && window.origin === 'null' && window !== parent) {
  document.currentScript?.remove();
  listenForPreview();
} else {
  startBoardRuntime();
  if (document.documentElement.hasAttribute('data-dc-watched')) respectMotion(document);
}
