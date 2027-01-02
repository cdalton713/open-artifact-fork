/** `sample.limits()`, answered from a source's `describe()`: free, local, asks nobody. */

import {
  MODEL_TIERS,
  SAMPLE_IMAGE_MEDIA_TYPES,
  SAMPLE_MAX_IMAGE_INPUT_BYTES,
  SAMPLE_MAX_IMAGES,
  SAMPLE_MAX_PROMPT_BYTES,
  SAMPLE_MAX_TOOLS,
  SAMPLE_MAX_WEB_SEARCHES,
  type SampleLimits,
  type SampleModelTier,
} from '@openartifactsai/protocol';
import type { ProviderDescription } from './types.ts';

/**
 * The limits of a view: `images` only when the page declares them and the source takes them, `tools` only when the
 * source runs them, `webSearch` only when the page declares it and the source searches, `modelTiers` the tiers the source has a model for (plus `inherit` when it can name the host's
 * model). Without a source at all (nothing set up yet) only the prompt cap is known.
 */
export function limitsFor(description: ProviderDescription | null, imagesDeclared: boolean, webSearchDeclared = false): SampleLimits {
  const limits: SampleLimits = { maxPromptBytes: SAMPLE_MAX_PROMPT_BYTES };
  if (!description) return limits;
  if (imagesDeclared && description.images) limits.images = { maxCount: SAMPLE_MAX_IMAGES, maxInputBytes: SAMPLE_MAX_IMAGE_INPUT_BYTES, mediaTypes: [...SAMPLE_IMAGE_MEDIA_TYPES] };
  if (description.tools) limits.tools = { maxCount: SAMPLE_MAX_TOOLS };
  if (webSearchDeclared && description.webSearch) limits.webSearch = { maxSearches: SAMPLE_MAX_WEB_SEARCHES };
  const tiers: SampleModelTier[] = MODEL_TIERS.filter((tier) => tier === 'default' || description.tiers.includes(tier));
  if (description.inherit) tiers.push('inherit');
  limits.modelTiers = tiers;
  return limits;
}
