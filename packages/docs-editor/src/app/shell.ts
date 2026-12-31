/** Page controls shared with the artifact frame. The standalone editor keeps its own controls. */
import { createShellBridge, openCount } from '@openartifactsai/editor-kit';
import type { ChromeFormat } from '@openartifactsai/protocol';
import type { DocExportFormat } from '@openartifactsai/runtime/doc-api';
import { docComments } from '../comments/store.ts';
import { selectionCommentable } from '../comments/actions.ts';
import { closeCommentList } from '../comments/list-view.ts';
import { setCommentMode } from '../comments/marks.ts';
import { tabNews, useReads } from '../comments/reads.ts';
import { useEditor } from '../editor/format.ts';
import { pillFacts, useConnection } from '../offline/connection.ts';
import { pillDetails } from '../offline/words.ts';
import { shellPeers } from '../presence/people.ts';
import { usePresence } from '../presence/presence.ts';
import { mayLock, setLocked } from '../saving/lock.ts';
import { LOCK_MENU_WORDS } from '../saving/words.ts';
import { followDocLink } from '../selbar/navigate.ts';
import { renameDoc } from '../topbar/DocTitle.tsx';
import { copyHtml, mayCopyHtml, useSnapshot } from '../topbar/copy-html.ts';
import { exportAsking, exportDoc, mayExportDoc } from '../topbar/export.ts';
import { hasSeveralTabs, scopeBusy } from '../topbar/export-scope.ts';
import { COPY_HTML, COPY_HTML_ABOUT } from '../topbar/html-copy.ts';
import { setTabsUi, getTabsUi } from '../tabs/state.ts';
import { getTopBar, setTopBar, useTopBar } from '../topbar/store.ts';
import { defaultPaper } from '../topbar/words.ts';
import { editorActions } from './actions.ts';
import { maybeSession } from './session.ts';
import { getDocs, setDocs, useDocs } from './store.ts';
import { useVersionHistory } from '../history/store.ts';
import { uiText } from '@openartifactsai/ui/language';

const bridge = createShellBridge(() => maybeSession()?.shell);
export const useDocShell = bridge.useShellDraws;

const labels: Record<DocExportFormat, string> = {
  docx: 'Word', pdf: 'PDF', markdown: 'Markdown', html: 'HTML', text: uiText('Text'),
};

/** Formats whose Shell row asks which tabs to export, in a doc of several; the others export the open tab. */
const ASKS_SCOPE: ReadonlySet<string> = new Set<DocExportFormat>(['docx', 'pdf']);

/** The paper sizes of a PDF, the reader's usual one first: the Shell exports the first by itself. */
const PAPERS = [{ id: 'a4', label: 'A4' }, { id: 'letter', label: 'US Letter' }].sort((a, b) => Number(b.id === defaultPaper()) - Number(a.id === defaultPaper()));

/** Copy HTML's row on the Shell's Export page: no file, the open tab on the clipboard. */
const COPY_FORMAT = 'copyhtml';

function formats(): ChromeFormat[] {
  const several = hasSeveralTabs();
  const disabled = !!getTopBar().exporting;
  const files = maybeSession() && mayExportDoc() ? Object.entries(labels) : [];
  return [
    ...files.map(([format, label]) => ({
      format, label, disabled,
      ...(several && ASKS_SCOPE.has(format) ? { interactive: true } : {}),
      ...(format === 'pdf' ? { variants: PAPERS } : {}),
    })),
    ...(mayCopyHtml() ? [{ format: COPY_FORMAT, label: COPY_HTML, description: COPY_HTML_ABOUT, disabled }] : []),
  ];
}

export function startDocShell(): void {
  const shell = maybeSession()?.shell;
  if (!shell) return;
  const report = () => {
    const { project, writable, comments, saving, activeTab } = getDocs();
    const { available, threads, on } = docComments.store.getState();
    const states = Object.values(saving);
    const dirty = states.includes('unsaved') || states.includes('stopped');
    const offline = pillFacts(useConnection.getState(), getDocs().commentable);
    // Edits kept in this browser wait: leaving the page loses none of them.
    const waiting = offline?.face === 'kept' && offline.waits && !states.includes('stopped') ? offline : null;
    const presence = usePresence.getState();
    bridge.setShellReport({
      title: project?.name,
      // The button turns comment mode on and off (comment, or draw marks to comment with); the list is in its menu.
      comments: { available, on, open: comments === 'all', count: openCount(threads), pageButton: false, unread: comments !== 'all' && tabNews(activeTab), annotate: true, ...(useVersionHistory.getState().preview ? { blocked: 'older_version' as const } : {}) },
      share: true, history: true, exports: formats().length > 0, formats: formats(), hasContent: !!project?.files.length,
      ...(waiting ? { savedWhy: pillDetails(waiting).join(' ') } : {}),
      saved: waiting ? 'waiting' : dirty ? 'unsaved' : states.includes('reconnecting') ? 'reconnecting' : states.includes('saving') || states.includes('syncing') ? 'saving' : !writable ? 'readonly' : 'saved',
      leaveLosesWork: !waiting && (dirty || states.includes('saving')),
      actions: [
        { id: 'open_find' },
        { id: 'open_page_list' },
        ...(writable ? [{ id: 'rename_doc', label: uiText('Rename') }] : []),
        ...(selectionCommentable(useEditor.getState().state) ? [{ id: 'comment_selection' }] : []),
        ...(mayLock() ? [{ id: 'lock_doc', label: project?.locked ? LOCK_MENU_WORDS.unlock : LOCK_MENU_WORDS.lock }] : []),
      ],
      // Who else is here shows in the Shell's bar, not on the page.
      ...(presence.available ? { peers: shellPeers(presence.peers, maybeSession()?.viewer.id ?? null) } : {}),
    });
  };
  bridge.onShellCommand(command => {
    switch (command.cmd) {
      case 'history': setDocs({ history: !getDocs().history }); break;
      case 'comments_mode': setCommentMode(command.on ?? !docComments.store.getState().on, command.tool); break;
      case 'comments_list':
        if (command.open === false) closeCommentList();
        else setDocs({ comments: 'all' });
        break;
      case 'goto_doc': followDocLink(command.hash); break;
      case 'rename': {
        const { request } = command;
        if (request === undefined) void renameDoc(command.title);
        // The Shell asked, and tells the person itself when the name was not saved.
        else void renameDoc(command.title, { quiet: true }).then(state => shell.renameState(request, state));
        break;
      }
      case 'action':
        if (command.id === 'rename_doc' && getDocs().writable) setTopBar({ renaming: true });
        if (command.id === 'open_page_list') setTabsUi({ pickerOpen: !getTabsUi().pickerOpen });
        if (command.id === 'open_find') editorActions.find('find');
        if (command.id === 'comment_selection') editorActions.comment();
        if (command.id === 'lock_doc' && mayLock()) void setLocked(!getDocs().project?.locked);
        break;
      case 'exports': return formats().map(f => ({ label: f.label! }));
      case 'export': {
        const format = formats().find(f => f.label === command.label)?.format;
        if (format === COPY_FORMAT) void copyHtml();
        else if (format) void exportDoc({ format: format as DocExportFormat, scope: 'tab', paper: defaultPaper() });
        break;
      }
      case 'export_format': {
        if (scopeBusy()) { shell.exportState(command.request, 'busy'); break; }
        const offered = formats().find(f => f.format === command.format);
        if (!offered || (command.variant && !offered.variants?.some(v => v.id === command.variant))) {
          shell.exportState(command.request, 'unsupported');
          break;
        }
        shell.exportState(command.request, 'started');
        if (offered.format === COPY_FORMAT) {
          void copyHtml().then(ok => shell.exportState(command.request, ok === null ? 'declined' : ok ? 'done' : 'failed'));
          break;
        }
        const format = command.format as DocExportFormat;
        const paper = command.variant === 'a4' || command.variant === 'letter' ? command.variant : defaultPaper();
        const run = offered.interactive ? exportAsking(format, paper) : exportDoc({ format, scope: hasSeveralTabs() ? 'tab' : 'doc', paper });
        void run.then(ok => shell.exportState(command.request, ok === null ? 'declined' : ok ? 'done' : 'failed'));
        break;
      }
    }
  });
  bridge.startShell();
  report();
  useDocs.subscribe(report);
  useConnection.subscribe(report);
  docComments.store.subscribe(report);
  useReads.subscribe(report);
  useEditor.subscribe(report);
  useTopBar.subscribe(report);
  useSnapshot.subscribe(report);
  usePresence.subscribe(report);
  useVersionHistory.subscribe(report);
}
