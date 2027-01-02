/** The vendors the package knows, by the name a source's `provider` says. */

import type { MediaProviderInfo } from '@openartifactsai/protocol';
import { ark } from './ark.ts';
import { elevenlabs } from './elevenlabs.ts';
import { gemini } from './gemini.ts';
import { openai } from './openai.ts';
import { speechSdk } from './speech-sdk.ts';
import type { MediaProvider } from './types.ts';

/** Each provider by its name, in the order lists show them. */
export const MEDIA_PROVIDERS: Readonly<Record<string, MediaProvider>> = Object.freeze({
  openai,
  elevenlabs,
  gemini,
  ark,
  'speech-sdk': speechSdk,
});

/** The provider a source names, or undefined. */
export function providerNamed(name: unknown): MediaProvider | undefined {
  return typeof name === 'string' && Object.hasOwn(MEDIA_PROVIDERS, name) ? MEDIA_PROVIDERS[name] : undefined;
}

/** The catalog: what the add-a-source steps offer, one entry a provider. Nothing here reaches the network. */
export function providerCatalog(): MediaProviderInfo[] {
  return Object.values(MEDIA_PROVIDERS).map((provider) => structuredClone(provider.info));
}
