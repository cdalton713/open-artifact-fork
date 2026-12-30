import { keepEmbedInput } from '@openartifactsai/runtime';
import { isInlineDisplay } from './display-mode.ts';

// Listen before the language pack and the live store finish loading.
if (isInlineDisplay()) keepEmbedInput();
