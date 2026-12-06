import type { AgentAppView, AgentGuideView, AgentResultView, AgentsAnswer, AgentsConfirm, AgentsRequest, AgentsView, SkillTargetView, SkillView } from '../../src/agent-apps.ts';
import type { WordsProps } from './types.ts';
import type { Translate } from './words.ts';
// Agent plugins (the home tab's page of that name, opened from the sidebar's row, the app menu or the notice of a new
// version): the agent apps on this computer and the Open Artifacts plugin in each (one main button per app, the rest in its ⋯ menu), the apps not found, and the skill for any other
// agent as a list of places, each with its state and buttons: every global skills folder (installed or not) and any
// other folder with a whole copy, the projects with a copy, Update All, and an MCP server entry. The main process runs
// everything (`agent-apps.ts`) and decides what is asked first; this page names apps, actions, folders and copies only
// as the view gave them, shows the questions and the Steps dialog, and words every code of the engine's (its English
// when this app has no words for one yet).
import { Dialog, SettingsButton, SettingsGroup, SettingsNote, SettingsRow, SettingsSegmented, SettingsSelect, fill } from '@openartifactsai/library-page';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Menu } from '../../../../packages/library-page/src/components/Menu.tsx';
import { AGENT_CODES, PROJECT_SUBDIRS, errorArgs, type ProjectSubdir } from '../../src/agent-contract.ts';

const ENGLISH: Readonly<Record<string, string>> = AGENT_CODES;

/** The view, kept current. */
export function useAgents() {
  const [view, setView] = useState<AgentsView | null>(null);
  useEffect(() => {
    let live = true;
    const stop = window.desktop.agents.onChange((next) => live && setView(next));
    void window.desktop.agents.get(false).then((next) => live && setView((was) => was ?? next));
    return () => {
      live = false;
      stop();
    };
  }, []);
  return view;
}

/** What can be updated here: the apps' plugins and the copies of the skill (the sidebar's dot). */
export const agentsUpdates = (view: AgentsView | null) => (view?.updatable ?? 0) + (view?.skillUpdates ?? 0);

/** A refusal of the main process's, with its code (`agents_busy`, …) when it has one. */
class AgentsFailure extends Error {
  code: string | null;
  constructor(message: string, code: string | null) {
    super(message);
    this.code = code;
  }
}

async function agentsDo(request: AgentsRequest): Promise<AgentsAnswer> {
  const out = await window.desktop.agents.do(request);
  if (!out || out.ok !== true) throw new AgentsFailure(out?.error || 'no answer', out?.code ?? null);
  return out.value;
}

/** A sentence of the engine's in this app's words, else in the engine's English. */
export function agentSay(t: Translate, note: { code: string; args?: Record<string, string> }) {
  // A plugin folder in the app's own folder that Open Artifacts did not put there has no "installed from" to name.
  const key = `agents.code.${note.code}${note.code === 'replaces-other-source' && note.args?.source === 'copy' ? '.copy' : ''}`;
  const own = t(key, note.args);
  if (own !== key) return own;
  const english = ENGLISH[note.code];
  return english ? fill(english, note.args ?? {}) : note.code;
}

/** An action's error in this app's words when its English can be read back, else the engine's English. */
export function errorSay(t: Translate, error: NonNullable<AgentResultView['error']>) {
  if (!error.code) return error.message;
  const english = ENGLISH[error.code];
  const args = english ? errorArgs(english, error.message) : null;
  return args ? agentSay(t, { code: error.code, args }) : error.message;
}

/** A request's failure, in words. */
const failureSay = (t: Translate, failure: unknown) => {
  const code = failure instanceof AgentsFailure ? failure.code : null;
  const message = failure instanceof Error ? failure.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(failure);
  const key = `agents.error.${code}`;
  const own = code ? t(key) : key;
  return t('agents.failed', { message: own !== key ? own : message });
};

/** An action's name. */
const actionWord = (t: Translate, action: string) => {
  const key = `agents.action.${action}`;
  const word = t(key);
  return word !== key ? word : action;
};

/** Where an app's plugin is, in a few words. */
export function stateText(t: Translate, app: AgentAppView, carried: string) {
  const { state, version, legacy } = app.plugin;
  const v = version ?? t('agents.version.unknown');
  switch (state) {
    case 'absent':
      return t('agents.state.absent');
    case 'current':
      return t('agents.state.current', { version: v });
    case 'outdated':
      return t('agents.state.outdated', { version: v, carried });
    case 'newer':
      return t('agents.state.newer', { version: v });
    case 'legacy':
      return t('agents.state.legacy', { version: legacy?.version ?? version ?? t('agents.version.unknown'), carried });
    case 'broken':
      return version ? t('agents.state.brokenVersion', { version }) : t('agents.state.broken');
    case 'dev':
      return version ? t('agents.state.devVersion', { version }) : t('agents.state.dev');
  }
}

/** A copy of the skill's state in a few words (none: not installed there). */
function copyText(t: Translate, skill: SkillView | null, carried: string) {
  if (!skill) return t('agents.state.absent');
  const v = skill.version ?? t('agents.version.unknown');
  const state =
    skill.state === 'outdated'
      ? t('agents.state.outdated', { version: v, carried })
      : skill.state === 'legacy'
        ? t('agents.state.legacy', { version: v, carried })
        : skill.state === 'dev'
          ? skill.version
            ? t('agents.state.devVersion', { version: v })
            : t('agents.state.dev')
          : skill.state === 'newer'
            ? t('agents.state.newer', { version: v })
            : t('agents.state.current', { version: v });
  return skill.managed ? state : `${state} · ${t('agents.skill.unmanaged')}`;
}
/** Update is the main button of a copy older than the one here (never a link's). */
const canUpdate = (skill: SkillView | null) => !!skill && (skill.state === 'outdated' || skill.state === 'legacy');

/** The app is shown with the detected ones: found, or with something of its plugin's here. */
const detected = (app: AgentAppView) => app.app.found || app.plugin.state !== 'absent';
/** The actions a menu shows in the danger colour (never an app's main button). */
const DANGER = new Set(['uninstall', 'remove-legacy']);
/** An app's main button (the first action offered, unless it removes something) and the actions of its ⋯ menu. */
const split = (app: AgentAppView) => {
  const [first, ...rest] = app.actions;
  return first && !DANGER.has(first) ? { primary: first, rest } : { primary: null, rest: app.actions };
};

function Spinner() {
  return <span className="oa-spinner" aria-hidden="true" />;
}

const MoreIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
    <circle cx="3.5" cy="8" r="1.3" fill="currentColor" />
    <circle cx="8" cy="8" r="1.3" fill="currentColor" />
    <circle cx="12.5" cy="8" r="1.3" fill="currentColor" />
  </svg>
);

/** A menu item. */
function Item({ testId, label, danger, onSelect }: { testId: string; label: string; danger?: boolean; onSelect(): void }) {
  return (
    <button type="button" role="menuitem" className="oa-menu-item agents-menu-item" data-testid={testId} data-danger={danger ? 'true' : undefined} onClick={onSelect}>
      <span className="oa-menu-label">{label}</span>
    </button>
  );
}

/** How the last action went: done with what the person still does, or the error with the step that failed. */
function ResultNote({ t, result, onCopy }: WordsProps & { result: AgentResultView; onCopy(index: number): void }) {
  const failed = result.ok ? -1 : result.steps.findIndex((step) => step.code !== 0);
  const step = failed >= 0 ? result.steps[failed] : null;
  const doneKey = `agents.done.${result.action}`;
  const done = t(doneKey, { title: result.subject, path: result.subject, version: result.version ?? '' });
  return (
    <div className="agents-result" data-testid="agents-result" data-ok={result.ok ? 'true' : 'false'} role="status">
      {result.ok ? (
        <SettingsNote tone="success">{done !== doneKey ? done : t('agents.done.other', { title: result.subject })}</SettingsNote>
      ) : (
        <SettingsNote tone="danger" data-testid="agents-error">
          {result.error ? t('agents.notDoneWhy', { title: result.subject, error: errorSay(t, result.error) }) : t('agents.notDone', { title: result.subject })}
        </SettingsNote>
      )}
      {result.next.length > 0 && (
        <ul className="agents-next">
          {result.next.map((note, i) => (
            <li key={i} data-testid="agents-next">
              {agentSay(t, note)}
            </li>
          ))}
        </ul>
      )}
      {step && (
        <div className="agents-failed-step">
          <span className="oa-set-hint">
            {t('agents.failedStep', { label: agentSay(t, { code: step.label }) })}
            {step.code !== null ? ` · ${t('agents.exit', { code: String(step.code) })}` : ''}
          </span>
          {step.command && (
            <div className="agents-command">
              <code className="oa-set-code" data-testid="agents-step-command">
                {step.command}
              </code>
              <SettingsButton variant="quiet" data-testid="agents-step-copy" onClick={() => onCopy(failed)}>
                {t('agents.copy')}
              </SettingsButton>
            </div>
          )}
          {step.tail && (
            <details className="agents-tail" data-testid="agents-step-tail">
              <summary>{t('agents.output')}</summary>
              <pre className="oa-set-pre">{step.tail}</pre>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

/** One detected app: its state, its notes, its main button and its ⋯ menu. */
function AppRow({
  t,
  app,
  carried,
  busy,
  locked,
  onAct,
  onMenu,
}: WordsProps & { app: AgentAppView; carried: string; busy: string | null; locked: boolean; onAct(action: string): void; onMenu(anchor: HTMLElement): void }) {
  const { primary, rest } = split(app);
  const more = rest.length > 0 || !!app.plugin.path || !!app.plugin.legacy?.path;
  return (
    <SettingsRow
      className="agents-row"
      data-testid="agent-row"
      data-app={app.id}
      data-state={app.plugin.state}
      label={app.title}
      hint={<span data-testid="agent-state">{stateText(t, app, carried)}</span>}
      detail={
        app.notes.length > 0 && (
          <div className="agents-notes">
            {app.notes.map((note, i) => (
              <SettingsNote key={i} tone={note.code.startsWith('broken') || note.code === 'cli-not-found' ? 'warning' : 'info'} data-testid="agent-note" data-code={note.code}>
                {agentSay(t, note)}
              </SettingsNote>
            ))}
          </div>
        )
      }
    >
      {primary && (
        <SettingsButton
          variant={primary === 'guide' ? 'default' : 'primary'}
          data-testid="agent-primary"
          data-action={primary}
          disabled={locked}
          onClick={() => onAct(primary)}
        >
          {busy && <Spinner />}
          {actionWord(t, primary)}
        </SettingsButton>
      )}
      {more && (
        <button
          type="button"
          className="oa-set-icon-btn agents-more"
          data-testid="agent-more"
          aria-haspopup="menu"
          aria-label={t('agents.more', { title: app.title })}
          title={t('agents.more', { title: app.title })}
          disabled={locked}
          onClick={(event) => onMenu(event.currentTarget)}
        >
          <MoreIcon />
        </button>
      )}
    </SettingsRow>
  );
}

/**
 * A place for the skill: a global folder (`target`, with or without a copy) or a copy elsewhere. Its folder, whose it is
 * and the copy's state; Install where there is none, Update where it is older, the rest (Show in Finder, Uninstall) in
 * its ⋯ menu. A link is never changed: only shown.
 */
function PlaceRow({
  t,
  kind,
  target,
  skill,
  label,
  owner,
  carried,
  busy,
  locked,
  onInstall,
  onUpdate,
  onMenu,
}: WordsProps & {
  kind: 'global' | 'other' | 'project';
  target: SkillTargetView | null;
  skill: SkillView | null;
  label: string;
  owner: string;
  carried: string;
  busy: boolean;
  locked: boolean;
  onInstall(): void;
  onUpdate(): void;
  onMenu(anchor: HTMLElement): void;
}) {
  const full = skill?.path ?? target?.dir ?? label;
  return (
    <SettingsRow
      className="agents-row agents-place"
      data-testid="agent-skill-place"
      data-kind={kind}
      data-target={target?.id}
      data-state={skill?.state ?? 'absent'}
      data-form={skill?.form}
      data-scope={skill?.scope}
      label={
        <span className="agents-path" title={full}>
          {label}
        </span>
      }
      hint={
        <span data-testid="agent-skill-state">
          {owner} · {copyText(t, skill, carried)}
        </span>
      }
    >
      {busy && <Spinner />}
      {!skill && (
        <SettingsButton data-testid="agent-skill-install" disabled={locked} onClick={onInstall}>
          {t('agents.action.install')}
        </SettingsButton>
      )}
      {canUpdate(skill) && (
        <SettingsButton variant="primary" data-testid="agent-skill-update" disabled={locked} onClick={onUpdate}>
          {t('agents.action.update')}
        </SettingsButton>
      )}
      {skill && (
        <button
          type="button"
          className="oa-set-icon-btn agents-more"
          data-testid="agent-skill-more"
          aria-haspopup="menu"
          aria-label={t('agents.more', { title: label })}
          title={t('agents.more', { title: label })}
          disabled={locked}
          onClick={(event) => onMenu(event.currentTarget)}
        >
          <MoreIcon />
        </button>
      )}
    </SettingsRow>
  );
}

/** How a queue went (several projects, Update All): how many were done, then each folder with its result. */
function BatchNote({ t, kind, results, onCopy }: WordsProps & { kind: 'projects' | 'update-all'; results: AgentResultView[]; onCopy(result: AgentResultView, index: number): void }) {
  if (results.length === 1) return <ResultNote t={t} result={results[0]} onCopy={(index) => onCopy(results[0], index)} />;
  const done = results.filter((result) => result.ok).length;
  const next = new Map<string, AgentResultView['next'][number]>();
  for (const result of results) for (const note of result.next) next.set(`${note.code} ${JSON.stringify(note.args)}`, note);
  return (
    <div className="agents-result" data-testid="agents-batch" data-ok={done === results.length ? 'true' : 'false'} role="status">
      <SettingsNote tone={done === results.length ? 'success' : done ? 'warning' : 'danger'}>
        {t(`agents.batch.${kind}`, { done: String(done), total: String(results.length) })}
      </SettingsNote>
      <ul className="agents-batch">
        {results.map((result) => (
          <li key={result.id} data-testid="agents-batch-item" data-ok={result.ok ? 'true' : 'false'}>
            <span className="agents-path">{result.subject}</span>
            <span className="agents-batch-said" data-tone={result.ok ? 'success' : 'danger'}>
              {result.ok
                ? t(kind === 'projects' ? 'agents.batch.installed' : 'agents.batch.updated', { version: result.version ?? t('agents.version.unknown') })
                : result.error
                  ? t('agents.batch.failed', { error: errorSay(t, result.error) })
                  : t('agents.batch.notDone')}
            </span>
          </li>
        ))}
      </ul>
      {next.size > 0 && (
        <ul className="agents-next">
          {[...next.values()].map((note, i) => (
            <li key={i} data-testid="agents-next">
              {agentSay(t, note)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The question before an action: what it changes, and the person's yes. */
function ConfirmDialog({ t, confirm, onYes, onClose }: WordsProps & { confirm: AgentsConfirm; onYes(): void; onClose(): void }) {
  const first = confirm.reasons[0]?.code ?? 'restart';
  const subject: Record<string, string> =
    confirm.subject.kind === 'app'
      ? { title: confirm.subject.title }
      : confirm.subject.kind === 'skill'
        ? { title: confirm.subject.path, path: confirm.subject.path }
        : { title: '', path: '' };
  const danger = first === 'uninstall' || first === 'remove-legacy' || first === 'remove-skill';
  const title = t(`agents.confirm.title.${first}`, { ...subject, ...(confirm.reasons[0]?.args ?? {}) });
  return (
    <Dialog label={title} onClose={onClose} testId="agents-confirm">
      <h2>{title}</h2>
      {confirm.reasons.map((reason, i) => {
        const args = { ...subject, ...reason.args };
        const known = (reason.code !== 'replace' && reason.code !== 'restart') || !!args.path;
        const word = reason.code === 'replace' && args.source === 'copy' && args.path ? 'replaceCopy' : known ? reason.code : `${reason.code}Unknown`;
        return (
          <p key={i} data-testid="agents-confirm-reason" data-code={reason.code}>
            {t(`agents.confirm.${word}`, { source: '', ...args })}
          </p>
        );
      })}
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" data-testid="agents-confirm-cancel" onClick={onClose}>
          {t('agents.cancel')}
        </button>
        <button type="button" className="oa-btn" data-primary={danger ? undefined : 'true'} data-danger={danger ? 'true' : undefined} data-testid="agents-confirm-yes" onClick={onYes}>
          {t(`agents.confirm.yes.${first}`)}
        </button>
      </div>
    </Dialog>
  );
}

/** The Steps dialog of an app that installs its plugin itself: numbered steps, Copy and Show in Finder; Prepare. */
function StepsDialog({
  t,
  app,
  guide,
  error,
  locked,
  busy,
  result,
  onPrepare,
  onCopy,
  onReveal,
  onClose,
}: WordsProps & {
  app: AgentAppView;
  guide: AgentGuideView | null;
  error: string;
  locked: boolean;
  busy: boolean;
  /** How Prepare went, shown here because the dialog covers the list's result. */
  result: ReactNode;
  onPrepare(): void;
  onCopy(index: number): void;
  onReveal(index: number): void;
  onClose(): void;
}) {
  const title = t('agents.steps.title', { title: app.title });
  return (
    <Dialog label={title} onClose={onClose} testId="agents-steps" wide>
      <h2>{title}</h2>
      {app.actions.includes('prepare') && (
        <div className="oa-set-well agents-prepare">
          <span className="oa-set-hint">{t('agents.prepareHint')}</span>
          <SettingsButton variant="primary" data-testid="agents-prepare" disabled={locked} onClick={onPrepare}>
            {busy && <Spinner />}
            {actionWord(t, 'prepare')}
          </SettingsButton>
        </div>
      )}
      {result}
      {error && <p data-kind="error">{error}</p>}
      {!guide && !error && (
        <p className="oa-set-loading">
          <Spinner />
          {t('agents.steps.loading')}
        </p>
      )}
      {guide && guide.steps.length === 0 && <p>{t('agents.steps.none')}</p>}
      {guide && guide.steps.length > 0 && (
        <ol className="agents-steps">
          {guide.steps.map((step, i) => (
            <li key={i} data-testid="agents-step" data-code={step.code}>
              <span>{agentSay(t, step)}</span>
              {step.command && (
                <div className="agents-command">
                  <code className="oa-set-code">{step.command}</code>
                  <SettingsButton variant="quiet" data-testid="agents-guide-copy" onClick={() => onCopy(i)}>
                    {t('agents.copy')}
                  </SettingsButton>
                </div>
              )}
              {step.path && (
                <div className="agents-command">
                  <code className="oa-set-code">{step.path}</code>
                  <SettingsButton variant="quiet" data-testid="agents-guide-reveal" onClick={() => onReveal(i)}>
                    {t('agents.reveal')}
                  </SettingsButton>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" data-testid="agents-steps-close" onClick={onClose}>
          {t('agents.close')}
        </button>
      </div>
    </Dialog>
  );
}

/** "Add Projects…": the form (light by default, full with its size), then the folders in the system's dialog. */
function ProjectDialog({ t, onChoose, onClose }: WordsProps & { onChoose(full: boolean, subdir: ProjectSubdir): void; onClose(): void }) {
  const [form, setForm] = useState<'light' | 'full'>('light');
  const [subdir, setSubdir] = useState<ProjectSubdir>(PROJECT_SUBDIRS[0]);
  return (
    <Dialog label={t('agents.projectTitle')} onClose={onClose} testId="agents-project-dialog">
      <h2>{t('agents.projectTitle')}</h2>
      <div className="agents-form">
        <div className="oa-set-field">
          <span className="oa-set-field-label" id="agents-form-label">
            {t('agents.form')}
          </span>
          <SettingsSegmented
            aria-labelledby="agents-form-label"
            data-testid="agents-project-form"
            value={form}
            options={[
              { value: 'light', label: t('agents.form.light') },
              { value: 'full', label: t('agents.form.full') },
            ]}
            onChange={(next) => setForm(next === 'full' ? 'full' : 'light')}
          />
          <SettingsNote tone={form === 'full' ? 'warning' : 'info'} data-testid="agents-project-form-note">
            {t(form === 'full' ? 'agents.form.fullHint' : 'agents.form.lightHint')}
          </SettingsNote>
        </div>
        <div className="oa-set-field">
          <label className="oa-set-field-label" htmlFor="agents-project-subdir">
            {t('agents.subdir')}
          </label>
          <SettingsSelect
            id="agents-project-subdir"
            data-testid="agents-project-subdir"
            value={subdir}
            options={PROJECT_SUBDIRS.map((dir) => ({ value: dir, label: `${dir}/open-artifacts` }))}
            onChange={(next) => setSubdir((PROJECT_SUBDIRS as readonly string[]).includes(next) ? (next as ProjectSubdir) : PROJECT_SUBDIRS[0])}
          />
        </div>
      </div>
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" data-testid="agents-project-cancel" onClick={onClose}>
          {t('agents.cancel')}
        </button>
        <button type="button" className="oa-btn" data-primary="true" data-testid="agents-project-choose" onClick={() => onChoose(form === 'full', subdir)}>
          {t('agents.chooseProject')}
        </button>
      </div>
    </Dialog>
  );
}

/**
 * The page: its heading (the title, then `tools`, the window's own heading tools) and the list at the library's width,
 * with the library page's look. `onDialog(open)`: a dialog of the page's is open (the overlay).
 */
export function AgentAppsPage({
  t,
  agents,
  theme,
  platform,
  tools,
  onDialog,
}: WordsProps & { agents: AgentsView | null; theme: 'light' | 'dark'; platform: string; tools: ReactNode; onDialog(open: boolean): void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Opened: the keyboard starts at the top of the page.
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  return (
    <section className="oa-page agents-page" aria-labelledby="agents-page-title" data-testid="agents-page" data-theme={theme} data-platform={platform}>
      <div className="oa-scroll">
        <div className="oa-content">
          <div className="oa-heading agents-page-heading">
            <div className="oa-title">
              <h1 id="agents-page-title" ref={heading} tabIndex={-1}>
                {t('nav.agents')}
              </h1>
            </div>
            <div className="oa-tools">{tools}</div>
          </div>
          <p className="agents-page-sub">{t('agents.sub')}</p>
          <div className="oa-set">
            <AgentAppsList t={t} agents={agents} onDialog={onDialog} />
          </div>
        </div>
      </div>
    </section>
  );
}

/** The page's list. `agents`: the view (`useAgents`); `onDialog(open)`: a dialog of the list's is open (the overlay). */
function AgentAppsList({ t, agents, onDialog }: WordsProps & { agents: AgentsView | null; onDialog(open: boolean): void }) {
  const [confirm, setConfirm] = useState<AgentsConfirm | null>(null);
  const [steps, setSteps] = useState<{ id: string; guide: AgentGuideView | null; error: string } | null>(null);
  const [project, setProject] = useState(false);
  const [error, setError] = useState('');
  const [missingOpen, setMissingOpen] = useState(false);
  const [menu, setMenu] = useState<{ kind: 'app'; id: string; anchor: HTMLElement } | { kind: 'skill'; index: number; anchor: HTMLElement } | null>(null);
  const stepsRef = useRef(steps);
  stepsRef.current = steps;

  // On screen: the list is read again (and again when the window comes back to the front, from now on).
  useEffect(() => {
    void window.desktop.agents.get(true);
  }, []);
  const dialog = !!confirm || !!steps || project;
  useEffect(() => {
    onDialog(dialog);
  }, [dialog, onDialog]);
  useEffect(() => () => onDialog(false), [onDialog]);

  const report = agents?.report ?? null;
  const carried = report?.version ?? '';
  const locked = !!agents?.busy || !!agents?.queue;
  const apps = useMemo(() => report?.apps ?? [], [report]);
  const found = apps.filter(detected);
  const missing = apps.filter((app) => !detected(app));
  const last = agents?.results.find((result) => result.id === agents.last) ?? null;
  const appOf = (id: string) => apps.find((app) => app.id === id) ?? null;

  /** Reads the Steps dialog's guide again (after Prepare, the folder it names is there). */
  const loadGuide = async (id: string) => {
    try {
      const answer = await agentsDo({ act: 'guide', id });
      if (answer.kind === 'guide' && stepsRef.current?.id === id) setSteps({ id, guide: answer.guide, error: '' });
    } catch (failure) {
      if (stepsRef.current?.id === id) setSteps({ id, guide: null, error: failureSay(t, failure) });
    }
  };

  /** A request; a question it comes back with is shown, and a guide opens the Steps dialog. */
  const act = async (request: AgentsRequest) => {
    setError('');
    try {
      const answer = await agentsDo(request);
      if (answer.kind === 'confirm') setConfirm(answer.confirm);
      // An action from the Steps dialog (Prepare) changes what its steps say.
      if (answer.kind === 'done' && stepsRef.current) void loadGuide(stepsRef.current.id);
      return answer;
    } catch (failure) {
      const said = failureSay(t, failure);
      if (stepsRef.current && request.act !== 'copy' && request.act !== 'reveal') setSteps({ ...stepsRef.current, error: said });
      else setError(said);
      return null;
    }
  };

  const runApp = (app: AgentAppView, action: string) => {
    if (action === 'guide') {
      setSteps({ id: app.id, guide: null, error: '' });
      void loadGuide(app.id);
      return;
    }
    void act({ act: 'run', id: app.id, action });
  };

  const menuApp = menu?.kind === 'app' ? appOf(menu.id) : null;
  const menuSkill = menu?.kind === 'skill' && report ? (report.skills[menu.index] ?? null) : null;
  const closeMenu = () => setMenu(null);
  const stepsApp = steps ? appOf(steps.id) : null;
  const busyApp = agents?.busy?.kind === 'app' ? agents.busy.id : null;
  const generation = agents?.generation ?? 0;

  // The skill's places: the global folders' copies are on their folders' rows; any other whole copy, then the projects'.
  const skills = report?.skills ?? [];
  const inTargets = new Set((report?.skillTargets ?? []).map((target) => target.skill));
  const placed = skills.map((skill, index) => ({ skill, index })).filter(({ index }) => !inTargets.has(index));
  const others = placed.filter(({ skill }) => skill.scope === 'global');
  const projects = placed.filter(({ skill }) => skill.scope === 'project');
  const updatableCopies = skills.filter(canUpdate).length;
  const busyCopy = (skill: SkillView) => agents?.busy?.kind === 'skill' && agents.busy.path === skill.path;
  const copyStep = (result: AgentResultView, index: number) => void act({ act: 'copy', what: 'step', result: result.id, index });

  // How the last action went, under its group: a queue's results together, else the one.
  const batch = agents?.batch && last && agents.batch.results.includes(last.id) ? agents.batch : null;
  const resultFor = (group: 'apps' | 'skills') => {
    if (!last || last.group !== group) return null;
    if (batch) {
      const results = batch.results.map((id) => agents?.results.find((result) => result.id === id)).filter((result): result is AgentResultView => !!result);
      return <BatchNote t={t} kind={batch.kind} results={results} onCopy={copyStep} />;
    }
    return <ResultNote t={t} result={last} onCopy={(index) => copyStep(last, index)} />;
  };

  if (!agents || (!report && agents.reading)) {
    return (
      <div className="oa-set-stack" data-testid="agents-list">
        <p className="oa-set-loading" data-testid="agents-loading">
          <Spinner />
          {t('agents.detecting')}
        </p>
      </div>
    );
  }

  return (
    <div className="oa-set-stack" data-testid="agents-list" data-busy={locked ? 'true' : undefined}>
      <SettingsGroup>
        <SettingsRow
          label={<span data-testid="agents-version">{t('agents.carried', { version: carried || '…' })}</span>}
          hint={t('agents.carriedHint')}
          detail={
            <>
              {agents.failure && (
                <SettingsNote tone="danger" data-testid="agents-read-failed">
                  {t('agents.readFailed', { message: agents.failure })}
                </SettingsNote>
              )}
              {report && !report.node.ok && (
                <div className="agents-node">
                  <SettingsNote tone="warning" data-testid="agents-node">
                    {report.node.path ? t('agents.node.old', { version: report.node.version ?? '?', path: report.node.path }) : t('agents.node.missing')}
                  </SettingsNote>
                  <SettingsButton variant="quiet" data-testid="agents-node-help" onClick={() => void act({ act: 'link', to: 'node' })}>
                    {t('agents.node.help')}
                  </SettingsButton>
                </div>
              )}
            </>
          }
        >
          <SettingsButton data-testid="agents-redetect" disabled={agents.reading || locked} onClick={() => void window.desktop.agents.get(true)}>
            {agents.reading && <Spinner />}
            {t('agents.redetect')}
          </SettingsButton>
        </SettingsRow>
      </SettingsGroup>

      {error && (
        <SettingsNote tone="danger" data-testid="agents-request-error">
          {error}
        </SettingsNote>
      )}

      {report && (
        <div className="agents-block">
          <SettingsGroup title={t('agents.detected')} data-testid="agents-detected">
            {found.length === 0 && <SettingsRow hint={t('agents.noneDetected')} />}
            {found.map((app) => (
              <AppRow
                key={app.id}
                t={t}
                app={app}
                carried={carried}
                busy={busyApp === app.id ? app.id : null}
                locked={locked}
                onAct={(action) => runApp(app, action)}
                onMenu={(anchor) => setMenu({ kind: 'app', id: app.id, anchor })}
              />
            ))}
          </SettingsGroup>
          {resultFor('apps')}
        </div>
      )}

      {report && missing.length > 0 && (
        <SettingsGroup
          data-testid="agents-not-detected"
          data-open={missingOpen ? 'true' : 'false'}
          className="agents-missing"
          title={
            <button type="button" className="agents-toggle" data-testid="agents-not-detected-toggle" aria-expanded={missingOpen} onClick={() => setMissingOpen(!missingOpen)}>
              <svg aria-hidden="true" viewBox="0 0 16 16" width="11" height="11" className="agents-chevron">
                <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {t('agents.notDetected', { count: String(missing.length) })}
            </button>
          }
        >
          {missingOpen ? (
            missing.map((app) => (
              <SettingsRow key={app.id} data-testid="agent-missing" data-app={app.id} label={app.title} hint={t('agents.notFoundHint')}>
                <SettingsButton variant="quiet" data-testid="agent-docs" onClick={() => void act({ act: 'link', to: 'app', id: app.id })}>
                  {t('agents.docs')}
                </SettingsButton>
              </SettingsRow>
            ))
          ) : (
            <SettingsRow hint={missing.map((app) => app.title).join(t('agents.list'))} />
          )}
        </SettingsGroup>
      )}

      {report && (
        <div className="agents-block">
          <SettingsGroup
            title={t('agents.other')}
            data-testid="agents-other"
            action={
              (agents.queue || updatableCopies > 1) && (
                <div className="agents-group-action">
                  {agents.queue && (
                    <span className="oa-set-hint" data-testid="agents-queue">
                      <Spinner />
                      {t('agents.queue', { done: String(Math.min(agents.queue.done + 1, agents.queue.total)), total: String(agents.queue.total) })}
                    </span>
                  )}
                  {updatableCopies > 1 && (
                    <SettingsButton data-testid="agents-update-all" disabled={locked} onClick={() => void act({ act: 'skill-update-all', generation })}>
                      {t('agents.updateAll')}
                    </SettingsButton>
                  )}
                </div>
              )
            }
          >
            <SettingsRow className="agents-subhead" label={t('agents.globalFolders')} hint={t('agents.globalHint')}>
              <SettingsButton data-testid="agents-add-folder" disabled={locked} onClick={() => void act({ act: 'skill-global', target: 'other' })}>
                {t('agents.addFolder')}
              </SettingsButton>
            </SettingsRow>
            {report.skillTargets.map((target) => {
              const skill = target.skill === null ? null : (report.skills[target.skill] ?? null);
              return (
                <PlaceRow
                  key={target.id}
                  t={t}
                  kind="global"
                  target={target}
                  skill={skill}
                  label={target.display}
                  owner={target.title ?? t('agents.target.default')}
                  carried={carried}
                  busy={skill ? busyCopy(skill) : agents.busy?.kind === 'skill-install' && agents.busy.path === target.dir}
                  locked={locked}
                  onInstall={() => void act({ act: 'skill-global', target: target.id })}
                  onUpdate={() => target.skill !== null && void act({ act: 'skill', index: target.skill, generation, action: 'update' })}
                  onMenu={(anchor) => target.skill !== null && setMenu({ kind: 'skill', index: target.skill, anchor })}
                />
              );
            })}
            {others.map(({ skill, index }) => (
              <PlaceRow
                key={skill.path}
                t={t}
                kind="other"
                target={null}
                skill={skill}
                label={skill.display}
                owner={t('agents.place.other')}
                carried={carried}
                busy={busyCopy(skill)}
                locked={locked}
                onInstall={() => {}}
                onUpdate={() => void act({ act: 'skill', index, generation, action: 'update' })}
                onMenu={(anchor) => setMenu({ kind: 'skill', index, anchor })}
              />
            ))}
            <SettingsRow className="agents-subhead" label={t('agents.projects')} hint={t('agents.projectHint')}>
              <SettingsButton data-testid="agents-add-projects" disabled={locked} onClick={() => setProject(true)}>
                {t('agents.addProjects')}
              </SettingsButton>
            </SettingsRow>
            {projects.length === 0 && <SettingsRow className="agents-place" hint={t('agents.noProjects')} data-testid="agents-no-projects" />}
            {projects.map(({ skill, index }) => (
              <PlaceRow
                key={skill.path}
                t={t}
                kind="project"
                target={null}
                skill={skill}
                label={skill.project?.display ?? skill.display}
                owner={[t(`agents.skill.${skill.form}`), ...(skill.project?.subdir ? [skill.project.subdir] : [])].join(' · ')}
                carried={carried}
                busy={busyCopy(skill)}
                locked={locked}
                onInstall={() => {}}
                onUpdate={() => void act({ act: 'skill', index, generation, action: 'update' })}
                onMenu={(anchor) => setMenu({ kind: 'skill', index, anchor })}
              />
            ))}
            {report.mcp && (
              <SettingsRow
                label={t('agents.mcp')}
                hint={t('agents.mcpHint')}
                data-testid="agents-mcp"
                detail={<pre className="oa-set-pre agents-snippet">{report.mcp.json}</pre>}
              >
                <SettingsButton data-testid="agents-mcp-copy" onClick={() => void act({ act: 'copy', what: 'mcp' })}>
                  {t('agents.copy')}
                </SettingsButton>
              </SettingsRow>
            )}
          </SettingsGroup>
          {resultFor('skills')}
        </div>
      )}

      {menu && menuApp && (
        <Menu anchor={menu.anchor} label={t('agents.more', { title: menuApp.title })} onClose={closeMenu}>
          {split(menuApp).rest.map((action) => (
            <Item
              key={action}
              testId={`agent-menu-${action}`}
              label={action === 'guide' ? t('agents.action.guide') : actionWord(t, action)}
              danger={DANGER.has(action)}
              onSelect={() => {
                closeMenu();
                runApp(menuApp, action);
              }}
            />
          ))}
          {(menuApp.plugin.path || menuApp.plugin.legacy?.path) && (
            <>
              {split(menuApp).rest.length > 0 && <div className="oa-menu-rule" role="separator" />}
              <Item
                testId="agent-menu-reveal"
                label={t('agents.reveal')}
                onSelect={() => {
                  closeMenu();
                  void act({ act: 'reveal', what: 'app', id: menuApp.id });
                }}
              />
            </>
          )}
        </Menu>
      )}
      {menu && menuSkill && menu.kind === 'skill' && (
        <Menu anchor={menu.anchor} label={t('agents.more', { title: menuSkill.display })} onClose={closeMenu}>
          <Item
            testId="agent-skill-reveal"
            label={t('agents.reveal')}
            onSelect={() => {
              closeMenu();
              void act({ act: 'reveal', what: 'skill', index: menu.index, generation });
            }}
          />
          {menuSkill.state !== 'dev' && (
            <>
              <div className="oa-menu-rule" role="separator" />
              <Item
                testId="agent-skill-remove"
                label={t('agents.action.uninstall')}
                danger
                onSelect={() => {
                  closeMenu();
                  void act({ act: 'skill', index: menu.index, generation, action: 'remove' });
                }}
              />
            </>
          )}
        </Menu>
      )}

      {steps && stepsApp && (
        <StepsDialog
          t={t}
          app={stepsApp}
          guide={steps.guide}
          error={steps.error}
          locked={locked}
          busy={agents.busy?.kind === 'app' && agents.busy.id === stepsApp.id}
          result={
            last && last.group === 'apps' && last.action === 'prepare' && last.subject === stepsApp.title ? (
              <ResultNote t={t} result={last} onCopy={(index) => void act({ act: 'copy', what: 'step', result: last.id, index })} />
            ) : null
          }
          onPrepare={() => void act({ act: 'run', id: stepsApp.id, action: 'prepare' })}
          onCopy={(index) => void act({ act: 'copy', what: 'guide', id: stepsApp.id, index })}
          onReveal={(index) => void act({ act: 'reveal', what: 'guide', id: stepsApp.id, index })}
          onClose={() => setSteps(null)}
        />
      )}
      {project && (
        <ProjectDialog
          t={t}
          onClose={() => setProject(false)}
          onChoose={(full, subdir) => {
            setProject(false);
            void act({ act: 'skill-project', full, subdir });
          }}
        />
      )}
      {confirm && (
        <ConfirmDialog
          t={t}
          confirm={confirm}
          onClose={() => setConfirm(null)}
          onYes={() => {
            const ticket = confirm.ticket;
            setConfirm(null);
            void act({ act: 'confirm', ticket });
          }}
        />
      )}
    </div>
  );
}
