/**
 * A source's default model and effort (`lib/source-choice.ts`): a searchable model picker (an agent app's list is read
 * only when the picker opens) and the effort. The consent dialog keeps the draft and saves it on the source as the
 * person allows the page; the AI models panel saves each change at once.
 */

import type { ModelCatalogEntry, ModelEffort } from '@openartifactsai/protocol';
import { SelectInput, cn } from '@openartifactsai/ui';
import { useState } from 'react';
import { ModelPicker } from '../../components/ModelPicker.tsx';
import { errorText } from '../../lib/api.ts';
import { t } from '../../lib/i18n.ts';
import { EFFORT_LABELS, pickerModels } from '../../lib/model-picker.ts';
import { models as modelRoutes } from '../../lib/models-backend.ts';
import { choiceEfforts, choosesModel, keySourceModels, type ChoiceDraft, type SourceChoice } from '../../lib/source-choice.ts';

interface Catalog {
  models: ModelCatalogEntry[];
  loading: boolean;
  error: string;
  read: boolean;
}

/** The row, and `note` under it (where a change goes). */
export function SourceModelChoice({ choice, draft, note, disabled, className, onChange }: { choice: SourceChoice; draft: ChoiceDraft; note: string; disabled?: boolean; className?: string; onChange(draft: ChoiceDraft): void }) {
  const [catalog, setCatalog] = useState<Catalog>({ models: [], loading: false, error: '', read: false });
  const lists = choice.kind === 'harness' && choice.cli.lists;
  const read = (refresh: boolean): void => {
    if (!lists || catalog.loading || (catalog.read && !refresh)) return;
    setCatalog((current) => ({ ...current, loading: true, error: '' }));
    modelRoutes.modelsCatalog(choice.provider, refresh).then(
      (answer) => setCatalog({ models: answer.models, loading: false, error: answer.error ?? '', read: true }),
      (failure: unknown) => setCatalog((current) => ({ ...current, loading: false, error: errorText(failure), read: true })),
    );
  };
  const models = choice.kind === 'harness' ? pickerModels(catalog.models, choice.cli.known) : keySourceModels(choice.view);
  const own = choice.kind === 'harness' ? choice.cli.defaults.default : '';
  const efforts = choiceEfforts(choice);
  const sourceDefault = choice.kind === 'harness' ? t('harnessAppDefaultOption') : t('sourceEffortDefault');
  return (
    <div data-source-choice={choice.provider} className={cn('rounded-lg border border-line p-2.5', className)}>
      <div className="flex flex-wrap items-end gap-2">
        {choosesModel(choice) ? (
          <div className="min-w-0 flex-[2_1_12rem]">
            <div aria-hidden="true" className="mb-1 text-xs font-medium">{t('sourceModelDefault')}</div>
            <ModelPicker
              name="default"
              aria-label={t('sourceModelDefault')}
              value={draft.model}
              models={models}
              {...(choice.kind === 'harness' ? { defaultLabel: own ? t('harnessAppDefaultNamed', { model: own }) : t('harnessAppDefaultOption') } : {})}
              loading={catalog.loading}
              error={catalog.error}
              onOpen={() => read(false)}
              {...(lists ? { onRefresh: () => read(true) } : {})}
              className={disabled ? 'pointer-events-none opacity-45' : undefined}
              onChange={(model) => onChange({ ...draft, model })}
            />
          </div>
        ) : null}
        {efforts.length ? (
          <div className={cn('min-w-0 flex-[1_1_9rem]', disabled && 'pointer-events-none opacity-45')} data-source-choice-effort={draft.effort}>
            <div aria-hidden="true" className="mb-1 text-xs font-medium">{t('sourceEffort')}</div>
            <SelectInput
              aria-label={t('sourceEffort')}
              value={draft.effort}
              className="h-8 text-[13px]"
              options={[{ value: '', label: sourceDefault }, ...efforts.map((effort) => ({ value: effort, label: t(EFFORT_LABELS[effort]) }))]}
              onChange={(effort) => onChange({ ...draft, effort: effort as ModelEffort | '' })}
            />
          </div>
        ) : null}
      </div>
      <p className="mb-0 mt-1.5 text-xs text-fg-muted">{note}</p>
    </div>
  );
}
