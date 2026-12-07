/**
 * Which model answers a call: the page asks for a tier (or names a model); the person's source says which model each
 * tier is and which named models it accepts.
 *
 * - A tier the source has no model for answers with `default`, and `modelTierApplied` says `default`.
 * - A named model answers only when the source's `allowModels` lists it; else the tier answers, without an error, and
 *   `modelApplied` is absent. When it answers, the call counts as that model's tier or the one asked for if higher.
 * - `inherit`: the model the host names for the person (a Harness source), else `default`. `model` is ignored;
 *   `modelTierApplied` is `default` and `modelApplied` absent either way.
 */

import { MODEL_TIERS, type ModelTier, type SampleModelTier, type TierModels } from '@openartifactsai/protocol';

/** What {@link resolveTierModel} reads of a source. */
export interface TierSource {
  models: TierModels;
  allowModels?: readonly string[];
  /** The model the host says the person uses now, for `inherit`. */
  inheritModel?: string;
}

/** The model to run and what the result reports. */
export interface TierResolution {
  model: string;
  tierApplied: ModelTier;
  /** The page's named model, when it is the one that runs. */
  modelApplied?: string;
}

const rank = (tier: ModelTier): number => MODEL_TIERS.indexOf(tier);

/** The tier a model name belongs to: its place in the source's `models`, else a Claude family name, else null. */
export function tierOfModel(model: string, models: TierModels): ModelTier | null {
  for (const tier of MODEL_TIERS) if (models[tier] === model) return tier;
  if (/haiku/i.test(model)) return 'quick';
  if (/sonnet/i.test(model)) return 'default';
  if (/opus/i.test(model)) return 'complex';
  return null;
}

/** The model of `tier` (or `default` when the source has none), as `modelTierApplied` reports it. */
export function tierModel(tier: ModelTier, models: TierModels): { model: string; tierApplied: ModelTier } {
  const model = models[tier];
  return model ? { model, tierApplied: tier } : { model: models.default, tierApplied: 'default' };
}

export function resolveTierModel(asked: { modelTier: SampleModelTier; model?: string }, source: TierSource): TierResolution {
  if (asked.modelTier === 'inherit') {
    return source.inheritModel ? { model: source.inheritModel, tierApplied: 'default' } : tierModel('default', source.models);
  }
  const named = asked.model;
  if (named && source.allowModels?.includes(named)) {
    const own = tierOfModel(named, source.models);
    const tierApplied = own && rank(own) > rank(asked.modelTier) ? own : asked.modelTier;
    return { model: named, tierApplied, modelApplied: named };
  }
  return tierModel(asked.modelTier, source.models);
}
