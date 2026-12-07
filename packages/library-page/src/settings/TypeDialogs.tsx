/**
 * The Types section's dialogs. "Install type": a package (a `.oatype` file, or its https address) read and checked by
 * the daemon first (`types.preview`), then everything the person decides on (name, version, source, what the page may
 * use, which hosts it may reach, its SKILL.md in full), and only then Install. "Update" of an installed type reads its
 * recorded source again and shows the same. "New type": an id, a name, a template and where it goes; then its folder
 * and a prompt to give an agent.
 */
import type { AuthoringScope, TypePackagePreview, TypesNewRequest, TypesNewResponse, TypeTemplate } from '@openartifactsai/protocol';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Dialog } from '../components/Dialog.tsx';
import type { Translate } from '../i18n.ts';
import { Icon, ICON } from '../look.tsx';
import type { InstallingRequest } from './logic/connected-site-types.ts';
import { SettingsButton, SettingsNote, SettingsSegmented } from './primitives.tsx';
import { CopyBlock, errorText, useSettings } from './shared.tsx';

/** What the Install dialog opens with: nothing (the form), an installed type to update, or a site type's page. */
export type InstallOpen = Record<string, never> | InstallingRequest;

/** A file's bytes in base64, as `types.preview` takes them from a page. */
async function base64Of(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

function Fact({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="oa-set-fact">
      <span>{label}</span>
      <span data-testid={testId}>{children}</span>
    </div>
  );
}

/** What the package is, and its SKILL.md in full. */
function Preview({ preview, t }: { preview: TypePackagePreview; t: Translate }) {
  return (
    <div data-testid="type-preview" className="oa-set-preview">
      <p className="oa-set-preview-name">
        {preview.name} {preview.version}
      </p>
      {preview.description && <p className="oa-set-hint">{preview.description}</p>}
      <Fact label={t('packageId')}>{preview.id}</Fact>
      <Fact label={t('packageSource')} testId="type-preview-source">
        {preview.source}
      </Fact>
      {preview.site && (
        <>
          <Fact label={t('packagePublisher')} testId="type-preview-publisher">
            {t('packagePublisherText', { name: preview.site.publisher ?? t('siteTypeUnnamedPublisher'), site: preview.site.origin })}
          </Fact>
          <Fact label={t('packageSite')} testId="type-preview-site">
            {preview.site.remote ? t('packageSiteRemote', { site: preview.site.origin, remote: preview.site.remote }) : t('packageSitePublic', { site: preview.site.origin })}
          </Fact>
        </>
      )}
      <Fact label="sha256">
        <code>{preview.sha256}</code>
      </Fact>
      <Fact label={t('packageCapabilities')} testId="type-preview-capabilities">
        {preview.capabilities.length ? preview.capabilities.join(', ') : t('noCapabilities')}
      </Fact>
      <Fact label={t('packageNetwork')} testId="type-preview-network">
        {preview.network.length ? preview.network.join(', ') : t('noNetwork')}
      </Fact>
      {preview.replaces && <Fact label={t('packageReplaces')}>{t('packageReplacesText', { version: preview.replaces.version, source: preview.replaces.source })}</Fact>}
      {preview.warnings.map((warning) => (
        <SettingsNote key={warning} tone="warning">
          {warning}
        </SettingsNote>
      ))}
      <p className="oa-set-hint">
        {preview.skill ? t('packageSkill', { path: preview.skill.path, chars: String(preview.skill.chars), lines: String(preview.skill.lines) }) : t('packageNoSkill')}
      </p>
      {preview.skill && (
        <pre data-testid="type-preview-skill" className="oa-set-pre">
          {preview.skill.text}
        </pre>
      )}
      <p className="oa-set-hint">{t('packageThirdParty')}</p>
    </div>
  );
}

/** "Install type", or "Update" of an installed type. `onDone` gets the words of what was installed. */
export function InstallTypeDialog({ opened, onClose, onDone }: { opened: InstallOpen; onClose(): void; onDone(said: string): void }) {
  const { api, t } = useSettings();
  const update = 'update' in opened ? opened.update : undefined;
  // A site type's page: read at once (`auto`), or filled in for the person to choose the id (`as`) first.
  const pageUrl = 'url' in opened ? opened.url : undefined;
  const pageAs = 'url' in opened ? opened.as : undefined;
  const auto = 'url' in opened && opened.auto;
  const [url, setUrl] = useState(pageUrl ?? '');
  const [as, setAs] = useState(pageAs ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<TypePackagePreview | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const read = async (from: { file: File } | { url: string } | { update: string }, named = as) => {
    setBusy(true);
    setError('');
    try {
      const extra = named.trim() ? { as: named.trim() } : {};
      let body: unknown;
      if ('update' in from) body = { id: from.update };
      else if ('url' in from) {
        if (!from.url.trim()) throw new Error(t('needPackage'));
        body = { url: from.url.trim(), ...extra };
      } else body = { name: from.file.name, data: await base64Of(from.file), ...extra };
      setPreview(await api.call<TypePackagePreview>('update' in from ? 'types.update' : 'types.preview', { body }));
    } catch (failure) {
      setError(t('couldNotReadPackage', { error: errorText(failure) }));
    }
    setBusy(false);
  };
  useEffect(() => {
    if (update) void read({ update });
    else if (pageUrl && auto) void read({ url: pageUrl }, pageAs ?? '');
  }, []);

  const install = async () => {
    if (!preview || busy) return;
    setBusy(true);
    setError('');
    try {
      if (update) await api.call('types.update', { body: { id: update, sha256: preview.sha256 } });
      else await api.call('types.install', { body: { sha256: preview.sha256, ...(as.trim() ? { as: as.trim() } : {}) } });
      onDone(t(update ? 'typeUpdated' : 'typeInstalled', { type: preview.name, version: preview.version }));
    } catch (failure) {
      setBusy(false);
      setError(t('couldNotInstall', { error: errorText(failure) }));
    }
  };
  const submitUrl = (event: FormEvent) => {
    event.preventDefault();
    if (!busy) void read({ url });
  };
  const title = update ? t('updateTypeTitle', { id: update }) : t('installType');

  return (
    <Dialog label={title} onClose={onClose} wide testId="install-type-dialog">
      <h2>{title}</h2>
      {(preview || !update) && <p>{preview ? t('installTypeCheck') : t('installTypeDescription')}</p>}
      {preview ? (
        <>
          <Preview preview={preview} t={t} />
          {error && <SettingsNote tone="danger">{error}</SettingsNote>}
          <div className="oa-dialog-actions">
            <button type="button" className="oa-btn" onClick={onClose}>
              {t('dialog.cancel')}
            </button>
            <button type="button" className="oa-btn" data-primary="true" data-testid="type-install-confirm" disabled={busy} onClick={() => void install()}>
              {update ? t('updateType') : t('installTypeAs', { id: preview.id })}
            </button>
          </div>
        </>
      ) : update ? (
        <>
          {busy && (
            <p className="oa-set-loading" role="status">
              <span className="oa-spinner" aria-hidden="true" />
              {t('loading')}
            </p>
          )}
          {error && <SettingsNote tone="danger">{error}</SettingsNote>}
          <div className="oa-dialog-actions">
            <button type="button" className="oa-btn" onClick={onClose}>
              {t('dialog.close')}
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={submitUrl} data-testid="install-type-form" className="oa-set-dialog-form">
          <div>
            <SettingsButton disabled={busy} data-testid="install-type-file" onClick={() => input.current?.click()}>
              <Icon d={ICON.download} size={12} />
              {t('chooseTypePackage')}
            </SettingsButton>
            <input
              ref={input}
              type="file"
              accept=".oatype,application/zip"
              hidden
              data-testid="install-type-file-input"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file && !busy) void read({ file });
              }}
            />
          </div>
          <label className="oa-set-field">
            <span className="oa-set-field-label">{t('typePackageUrl')}</span>
            <span className="oa-set-inline-field">
              <input
                className="oa-set-input"
                name="url"
                value={url}
                placeholder="https://…/my-type-1.0.0.oatype"
                spellCheck={false}
                onChange={(event) => setUrl(event.target.value)}
              />
              <SettingsButton type="submit" disabled={busy || !url.trim()}>
                {t('readPackage')}
              </SettingsButton>
            </span>
          </label>
          {pageUrl && !auto && (
            <SettingsNote tone="warning" data-testid="install-type-clash">
              {t('siteTypeClashHint')}
            </SettingsNote>
          )}
          <label className="oa-set-field">
            <span className="oa-set-field-label">{t('installAs')}</span>
            <input className="oa-set-input" name="as" value={as} maxLength={64} spellCheck={false} onChange={(event) => setAs(event.target.value.toLowerCase())} />
            <span className="oa-set-hint">{t('installAsHint')}</span>
          </label>
          {busy && (
            <p className="oa-set-loading" role="status">
              <span className="oa-spinner" aria-hidden="true" />
              {t('loading')}
            </p>
          )}
          {error && <SettingsNote tone="danger">{error}</SettingsNote>}
          <div className="oa-dialog-actions">
            <button type="button" className="oa-btn" onClick={onClose}>
              {t('dialog.cancel')}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** A made type: its folder and the prompt to give an agent, each to copy. */
function Made({ made, onDone, t }: { made: TypesNewResponse; onDone(): void; t: Translate }) {
  const warnings = made.check.warnings.length;
  return (
    <div data-testid="type-made" className="oa-set-dialog-form">
      <p className="oa-set-preview-name">{t('typeMade', { id: made.id })}</p>
      <span className="oa-set-hint">{t('typeMadeAt')}</span>
      <CopyBlock text={made.dir} t={t} testId="type-made-dir" />
      <span className="oa-set-hint">{t('typeMadePrompt')}</span>
      <CopyBlock text={made.prompt} t={t} testId="type-made-prompt" />
      {warnings > 0 && <SettingsNote tone="warning">{t('typeCheckWarnings', { count: String(warnings) })}</SettingsNote>}
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" data-primary="true" data-testid="type-made-done" onClick={onDone}>
          {t('done')}
        </button>
      </div>
    </div>
  );
}

/** "New type". `onMade` runs once the type is written (the list reads again). */
export function NewTypeDialog({ onClose, onMade }: { onClose(): void; onMade(): void }) {
  const { api, t } = useSettings();
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<TypeTemplate>('page');
  const [scope, setScope] = useState<AuthoringScope>('user');
  const [project, setProject] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<TypesNewResponse | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const folder = project.trim();
    if (!id.trim()) return setError(t('needTypeId'));
    if (scope === 'project' && !folder.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(folder)) return setError(t('needProjectFolder'));
    setBusy(true);
    setError('');
    const request: TypesNewRequest = {
      id: id.trim(),
      template,
      scope,
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(scope === 'project' ? { project: folder } : {}),
    };
    try {
      setMade(await api.call<TypesNewResponse>('types.new', { body: request }));
      onMade();
    } catch (failure) {
      setError(t('couldNotMakeType', { error: errorText(failure) }));
    }
    setBusy(false);
  };

  return (
    <Dialog label={t('newType')} onClose={onClose} testId="new-type-dialog">
      <h2>{t('newType')}</h2>
      {made ? (
        <Made made={made} onDone={onClose} t={t} />
      ) : (
        <form onSubmit={(event) => void submit(event)} data-testid="new-type-form" className="oa-set-dialog-form">
          <p>{t('newTypeDescription')}</p>
          <label className="oa-set-field">
            <span className="oa-set-field-label">{t('typeId')}</span>
            <input
              className="oa-set-input"
              autoFocus
              required
              name="id"
              value={id}
              maxLength={64}
              spellCheck={false}
              onChange={(event) => setId(event.target.value.toLowerCase())}
            />
            <span className="oa-set-hint">{t('typeIdHint')}</span>
          </label>
          <label className="oa-set-field">
            <span className="oa-set-field-label">{t('typeName')}</span>
            <input className="oa-set-input" name="name" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
          </label>
          <div className="oa-set-field">
            <span className="oa-set-field-label">{t('typeTemplate')}</span>
            <SettingsSegmented<TypeTemplate>
              aria-label={t('typeTemplate')}
              value={template}
              onChange={setTemplate}
              options={[
                { value: 'page', label: t('templatePage') },
                { value: 'data', label: t('templateData') },
              ]}
            />
            <span className="oa-set-hint">{t(template === 'page' ? 'templatePageHint' : 'templateDataHint')}</span>
          </div>
          <div className="oa-set-field">
            <span className="oa-set-field-label">{t('typeScope')}</span>
            <SettingsSegmented<AuthoringScope>
              aria-label={t('typeScope')}
              value={scope}
              onChange={setScope}
              options={[
                { value: 'user', label: t('scopeUser') },
                { value: 'project', label: t('scopeProject') },
              ]}
            />
            <span className="oa-set-hint">{t(scope === 'user' ? 'scopeUserHint' : 'scopeProjectHint')}</span>
          </div>
          {scope === 'project' && (
            <label className="oa-set-field">
              <span className="oa-set-field-label">{t('projectFolder')}</span>
              <input className="oa-set-input" name="project" value={project} placeholder={t('projectFolderHint')} onChange={(event) => setProject(event.target.value)} />
            </label>
          )}
          {error && <SettingsNote tone="danger">{error}</SettingsNote>}
          <div className="oa-dialog-actions">
            <button type="button" className="oa-btn" onClick={onClose}>
              {t('dialog.cancel')}
            </button>
            <button type="submit" className="oa-btn" data-primary="true" disabled={busy || !id.trim()}>
              {t('create')}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
