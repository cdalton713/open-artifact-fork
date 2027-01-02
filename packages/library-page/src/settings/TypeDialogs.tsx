/**
 * The Types section's dialogs. "Install type": a package (a `.zip` file, or a `.oatype` one, its https address, or a
 * folder of a GitHub repository: `owner/repo[/path]` or its github.com address) read and checked by
 * the daemon first (`types.preview`), then everything the person decides on (name, version, source, what the page may
 * use, which hosts it may reach, its SKILL.md in full), and only then Install. "Update" of an installed type reads its
 * recorded source again and shows the same, with what changes from the copy installed now. "New type": an id, a name,
 * a template (or a built-in type to build a template on) and where it goes; then its folder and a prompt to give an
 * agent. The gallery's details show the same {@link Preview} before an install or an update.
 */
import { BUILTIN_TYPE_IDS, type AuthoringScope, type TypePackagePreview, type TypesNewRequest, type TypesNewResponse, type TypeTemplate, type TypeUpdateChanges } from '@openartifactsai/protocol';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Dialog } from '../components/Dialog.tsx';
import { isKey, type Key, type Translate } from '../i18n.ts';
import { Icon, ICON, inTypeOrder } from '../look.tsx';
import type { InstallingRequest } from './logic/connected-site-types.ts';
import { SettingsButton, SettingsNote, SettingsSegmented } from './primitives.tsx';
import { CopyBlock, errorFix, errorText, useSettings } from './shared.tsx';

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

/**
 * What an update changes from the installed copy ({@link TypePackagePreview.changes}): capabilities and sites added and
 * removed, a template's new bases and its changed line in every agent session's prompt, and the lines of its SKILL.md
 * that changed.
 */
export function Changes({ changes, editedSaid, t }: { changes: TypeUpdateChanges; editedSaid?: boolean; t: Translate }) {
  const lists: Array<[Key, string[]]> = [
    ['gallery.changesCapAdded', changes.capabilities.added],
    ['gallery.changesCapRemoved', changes.capabilities.removed],
    ['gallery.changesNetAdded', changes.network.added],
    ['gallery.changesNetRemoved', changes.network.removed],
  ];
  const steps: Array<[Key, string[]]> = [
    ['gallery.changesStepAddresses', changes.steps?.addresses ?? []],
    ['gallery.changesStepCommands', changes.steps?.commands ?? []],
    ['gallery.changesStepScripts', changes.steps?.scripts ?? []],
  ];
  const moved = lists.filter(([, list]) => list.length > 0);
  return (
    <div data-testid="type-preview-changes" className="oa-set-changes">
      <p className="oa-set-preview-name">{t('gallery.changes')}</p>
      {changes.edited && !editedSaid && (
        <SettingsNote tone="warning" data-change="Edited">
          {t('gallery.changesEdited')}
        </SettingsNote>
      )}
      {moved.length ? (
        moved.map(([key, list]) => (
          <SettingsNote key={key} tone={key.endsWith('Added') ? 'warning' : 'info'} data-change={key.slice('gallery.changes'.length)}>
            {t(key, { list: list.join(', ') })}
          </SettingsNote>
        ))
      ) : (
        <p className="oa-set-hint">{t('gallery.changesNone')}</p>
      )}
      {steps.map(
        ([key, list]) =>
          list.length > 0 && (
            <SettingsNote key={key} tone="warning" data-change={key.slice('gallery.changes'.length)}>
              {t(key, { list: list.join(' · ') })}
            </SettingsNote>
          ),
      )}
      {changes.base && (
        <SettingsNote tone="warning" data-change="Base">
          {t('gallery.changesBase', { from: changes.base.from.join(', '), to: changes.base.to.join(', ') })}
        </SettingsNote>
      )}
      {changes.promptLine && (
        <>
          <p className="oa-set-hint">{t('gallery.changesPromptLine')}</p>
          <pre data-testid="type-preview-prompt-line-diff" className="oa-set-pre oa-set-diff">
            <span data-line="removed">
              - {changes.promptLine.from ?? '—'}
              {'\n'}
            </span>
            <span data-line="added">+ {changes.promptLine.to ?? '—'}</span>
          </pre>
        </>
      )}
      {changes.skill.changed ? (
        changes.skill.lines?.length ? (
          <>
            <p className="oa-set-hint">{t('gallery.changesSkill')}</p>
            <pre data-testid="type-preview-skill-diff" className="oa-set-pre oa-set-diff">
              {changes.skill.lines.map((line, i) => (
                <span key={i} data-line={line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : 'same'}>
                  {line}
                  {'\n'}
                </span>
              ))}
            </pre>
          </>
        ) : (
          <p className="oa-set-hint">{t('gallery.changesSkillSome')}</p>
        )
      ) : (
        <p className="oa-set-hint">{t('gallery.changesSkillSame')}</p>
      )}
    </div>
  );
}

/** What the package is (where from, what it may use, what it changes), and its SKILL.md in full. */
export function Preview({ preview, t }: { preview: TypePackagePreview; t: Translate }) {
  return (
    <div data-testid="type-preview" className="oa-set-preview">
      <p className="oa-set-preview-name">
        {preview.name} {preview.version}
      </p>
      {preview.description && <p className="oa-set-hint">{preview.description}</p>}
      <Fact label={t('packageId')}>{preview.id}</Fact>
      <Fact label={t('packageSource')} testId="type-preview-source">
        {preview.marketplace
          ? t('gallery.fromMarket', { name: `${preview.marketplace.slug}@${preview.marketplace.name}`, source: preview.marketplace.sourceText, at: preview.marketplace.at })
          : preview.source}
        {preview.marketplace?.official && <span className="oa-set-tag" data-tone="accent">{t('gallery.official')}</span>}
      </Fact>
      {preview.template && (
        <Fact label={t('gallery.opens')} testId="type-preview-template">
          {t('gallery.templateFacts', { base: preview.template.base.join(', '), count: String(preview.template.starter.length) })}
        </Fact>
      )}
      {preview.promptLine && (
        <>
          <p className="oa-set-hint">{t('gallery.promptLine')}</p>
          <pre data-testid="type-preview-prompt-line" className="oa-set-pre">
            {preview.promptLine}
          </pre>
        </>
      )}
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
      {preview.changes && <Changes changes={preview.changes} t={t} />}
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
      // A repository that is a marketplace, a repository not found: what to do is in its `fix`.
      const fix = errorFix(failure);
      setError(t('couldNotReadPackage', { error: errorText(failure) }) + (fix ? ` ${fix}` : ''));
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
              accept=".zip,.oatype,application/zip"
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
                placeholder={t('typePackageUrlHint')}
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

/** What New type makes: a type with a page of its own (`page`, `data`), or a template on a built-in type (`base`). */
type NewKind = TypeTemplate | 'base';

/** The built-in types a template may be built on, in the page's order. */
const BASES = inTypeOrder(BUILTIN_TYPE_IDS);

/**
 * "New type". `onMade` runs once the type is written (the list reads again). `template`: open on "On a built-in
 * type", which makes a template (`types.new {base}`). `onDescribe`: the line at its head that offers to make a
 * template from a sentence instead (gallery/MakeTemplate.tsx).
 */
export function NewTypeDialog({
  onClose,
  onMade,
  onDescribe,
  template: asTemplate = false,
}: {
  onClose(): void;
  onMade(): void;
  onDescribe?(): void;
  template?: boolean;
}) {
  const { api, t } = useSettings();
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<NewKind>(asTemplate ? 'base' : 'page');
  const [base, setBase] = useState<string>(BASES.includes('slides') ? 'slides' : BASES[0]!);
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
      ...(template === 'base' ? { base } : { template }),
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
          {onDescribe && (
            <p className="oa-set-hint" data-testid="new-type-describe">
              {t('makeTemplate.instead')}{' '}
              <button type="button" className="oa-glink" onClick={onDescribe}>
                {t('makeTemplate.insteadLink')}
              </button>
            </p>
          )}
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
            <SettingsSegmented<NewKind>
              aria-label={t('typeTemplate')}
              value={template}
              onChange={setTemplate}
              options={[
                { value: 'page', label: t('templatePage') },
                { value: 'data', label: t('templateData') },
                { value: 'base', label: t('gallery.newBase') },
              ]}
            />
            <span className="oa-set-hint">{t(template === 'page' ? 'templatePageHint' : template === 'data' ? 'templateDataHint' : 'gallery.newBaseHint')}</span>
          </div>
          {template === 'base' && (
            <label className="oa-set-field">
              <span className="oa-set-field-label">{t('gallery.newBaseType')}</span>
              <select className="oa-set-input" name="base" data-testid="new-type-base" value={base} onChange={(event) => setBase(event.target.value)}>
                {BASES.map((type) => {
                  const key = `type.${type}`;
                  return (
                    <option key={type} value={type}>
                      {isKey(key) ? t(key) : type}
                    </option>
                  );
                })}
              </select>
            </label>
          )}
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
