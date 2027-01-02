/**
 * The add-a-source steps' third way: a tool of a connector. Lists the connectors (`connectors.json`, and the MCP servers
 * a connected agent app lends as `host:<name>`) with their tools, from `media.tools`, and the mapping: a shipped one
 * for a tool of that name, or the person's own typed as JSON. The checks are logic/media-tool-sources.ts.
 */
import { MEDIA_KINDS, type MediaToolServerView, type MediaToolsResponse } from '@openartifactsai/protocol';
import { useEffect, useId, useState } from 'react';
import { MEDIA_KIND_WORDS, type MediaDraft } from './logic/media-sources.ts';
import { mediaToolLentSlowKindsOf, mediaToolMappingText, mediaToolPresetLabel, mediaToolsCall, withMediaToolChoice, withMediaToolMap, withMediaToolPreset } from './logic/media-tool-sources.ts';
import { SettingsButton, SettingsNote, SettingsSelect, type SettingsChoice } from './primitives.tsx';
import { errorText, useSettings } from './shared.tsx';
import { Field } from './SourceForm.tsx';

/** Props of {@link MediaToolPicker}. */
export interface MediaToolPickerProps {
  draft: MediaDraft;
  onChange(next: MediaDraft): void;
}

/** The connector, its tool and the mapping (step one of the add-a-source steps, origin `tool`). */
export function MediaToolPicker({ draft, onChange }: MediaToolPickerProps) {
  const { api, t } = useSettings();
  const ids = { server: useId(), tool: useId(), preset: useId(), map: useId() } as const;
  const [answer, setAnswer] = useState<MediaToolsResponse | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = () => {
    setLoading(true);
    setError('');
    mediaToolsCall(api).then(
      (got) => {
        setAnswer(got);
        setLoading(false);
      },
      (failure: unknown) => {
        setError(t('mediaToolsCouldNotLoad', { error: errorText(failure) }));
        setLoading(false);
      },
    );
  };
  useEffect(load, []);

  const servers: MediaToolServerView[] = answer?.servers ?? [];
  // A saved source's connector stays a choice when the list no longer has it (turned off, or its app is closed).
  const chosen = servers.find((s) => s.server === draft.server);
  const serverChoices: SettingsChoice[] = [
    { value: '', label: t('mediaToolPick') },
    ...servers.map((s) => ({
      value: s.server,
      label: s.kind === 'host' ? t('mediaToolLent', { server: s.server, app: s.lender ?? s.server }) : s.server,
    })),
  ];
  if (draft.server && !chosen) serverChoices.push({ value: draft.server, label: draft.server });
  const tools = chosen?.tools ?? [];
  const toolChoices: SettingsChoice[] = [{ value: '', label: t('mediaToolPick') }, ...tools.map((tool) => ({ value: tool.name, label: tool.presets?.length ? t('mediaToolHasMapping', { tool: tool.name }) : tool.name }))];
  if (draft.tool && !tools.some((tool) => tool.name === draft.tool)) toolChoices.push({ value: draft.tool, label: draft.tool });
  const presets = (answer?.presets ?? []).filter((p) => p.tool === draft.tool);
  const presetChoices: SettingsChoice[] = [...presets.map((p) => ({ value: p.name, label: mediaToolPresetLabel(p, (kind) => t(MEDIA_KIND_WORDS[kind].label)) })), { value: '', label: t('mediaToolOwnMapping') }];
  if (draft.preset && !presets.some((p) => p.name === draft.preset)) presetChoices.unshift({ value: draft.preset, label: draft.preset });
  const shipped = presets.find((p) => p.name === draft.preset);
  const unfit = mediaToolMappingText(draft);
  const slow = mediaToolLentSlowKindsOf(draft);

  return (
    <div className="oa-set-well" data-media-tool-picker="">
      {loading && !answer && <SettingsNote>{t('mediaToolsLoading')}</SettingsNote>}
      {error && <SettingsNote tone="danger">{error}</SettingsNote>}
      {answer && !servers.length && <SettingsNote data-media-tools-none="">{t('mediaToolsNone')}</SettingsNote>}
      {(servers.length > 0 || draft.server) && (
        <Field id={ids.server} label={t('mediaToolServer')} {...(chosen && !chosen.available && chosen.reason ? { hint: chosen.reason } : {})}>
          <SettingsSelect
            id={ids.server}
            data-media-tool-server=""
            value={draft.server ?? ''}
            options={serverChoices}
            {...(chosen && !chosen.available ? { 'aria-describedby': `${ids.server}-hint` } : {})}
            onChange={(server) => onChange(withMediaToolChoice(draft, server, ''))}
          />
        </Field>
      )}
      {draft.server && (
        <Field id={ids.tool} label={t('mediaToolTool')}>
          <SettingsSelect id={ids.tool} data-media-tool-name="" value={draft.tool ?? ''} options={toolChoices} onChange={(tool) => onChange(withMediaToolChoice(draft, draft.server ?? '', tool))} />
        </Field>
      )}
      {draft.tool && (
        <Field id={ids.preset} label={t('mediaToolMapping')} hint={shipped ? t('mediaToolChecked', { where: shipped.checked }) : t('mediaToolOwnHint')}>
          <SettingsSelect id={ids.preset} data-media-tool-preset="" value={draft.preset ?? ''} aria-describedby={`${ids.preset}-hint`} options={presetChoices} onChange={(preset) => onChange(withMediaToolPreset(draft, preset))} />
        </Field>
      )}
      {shipped?.waits?.length ? <SettingsNote data-media-tool-waits="">{t('mediaToolWaits', { tool: shipped.waits.join(', ') })}</SettingsNote> : null}
      {draft.tool && (!draft.preset || draft.mapText) && (
        <Field id={ids.map} label={t('mediaToolMapJson')}>
          <textarea
            id={ids.map}
            className="oa-set-input"
            data-media-tool-map=""
            rows={8}
            spellCheck={false}
            value={draft.mapText ?? ''}
            placeholder={`{ "${MEDIA_KINDS[0]}": { "args": { "text": "{text}", "output_directory": "{outDir}" } } }`}
            onChange={(event) => onChange(withMediaToolMap(draft, event.target.value))}
          />
        </Field>
      )}
      {unfit && <SettingsNote tone="warning">{unfit}</SettingsNote>}
      {slow.length ? (
        <SettingsNote tone="warning" data-media-tool-lent-limit="">
          {t('mediaToolLentLimit', { kinds: slow.map((kind) => t(MEDIA_KIND_WORDS[kind].label)).join(', ') })}
        </SettingsNote>
      ) : null}
      {(answer || error) && (
        <div>
          <SettingsButton variant="quiet" data-media-tools-reload="" disabled={loading} onClick={load}>
            {loading && <span className="oa-spinner" aria-hidden="true" />}
            {t('mediaToolsReload')}
          </SettingsButton>
        </div>
      )}
    </div>
  );
}
