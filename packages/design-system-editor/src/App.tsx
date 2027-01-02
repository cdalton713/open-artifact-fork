/**
 * The Design System page: top bar, notices, the left navigation and the
 * section being read, and the composer.
 */

import { uiText } from './i18n/locale.ts';
import { Loader2, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Button, EmptyState, toast } from '@openartifactsai/ui';
import { inSafari, watchTextareaArrows } from '@openartifactsai/ui/textarea-arrows';
import { isTextField } from '@openartifactsai/editor-kit';
import { COMMENT_CURSOR } from '@openartifactsai/editor-kit/react';
import { useFiles } from './sync/files.ts';
import { useModel } from './model/model.ts';
import { useView, type SectionId } from './app/view.ts';
import { startSession } from './host/session.ts';
import { explainReadOnly } from './sync/transfer.ts';
import { loadSystem } from './sync/sync.ts';
import { startPresence } from './agent/agent.ts';
import { startShellBridge } from './host/shell.ts';
import { collabAside, startCollab } from './collab/collab.ts';
import { openComments, parseAnchor, useComments } from './comments/comments.ts';
import { useHistory } from './history/history.ts';
import { syncHostedFonts } from './typography/fonts.ts';
import { watchPrinting } from './preview/print.ts';
import { installKeyboard } from './navigation/keys.ts';
import { Composer, ConflictBar, PipelineBanner, ReadOnlyBar, SetupNotice, TopBar, TransferBar } from './app/Chrome.tsx';
import { Activity } from './agent/Activity.tsx';
import { CommentsOverlay } from './comments/Comments.tsx';
import { HistoryAside, NoticesBar, PreviewBar } from './collab/Collab.tsx';
import { Nav } from './navigation/Nav.tsx';
import { Overview } from './overview/Overview.tsx';
import { Colors } from './colors/Colors.tsx';
import { Typography } from './typography/Typography.tsx';
import { Scale } from './tokens/Scale.tsx';
import { Components } from './component-cards/Components.tsx';
import { Assets } from './assets/Assets.tsx';
import { OwnPageView } from './own-pages/OwnPage.tsx';
import { useOwnPages, useReadOwnPages } from './own-pages/own-pages.ts';
import { listsComponents, ownPageSection, type OwnPage } from './own-pages/own-page-rules.ts';
import { Files } from './files/Files.tsx';
import { droppedBrandFiles } from './files/drop-files.ts';
import { inArtifact } from './host/embedded.ts';
import { goWhereFilesLanded, importBrandFiles } from './model/edit.ts';
import { useAnchor } from './sections/common.tsx';
import { Welcome } from './overview/Welcome.tsx';

/** Connects and loads. Runs once. */
async function boot(): Promise<void> {
  try {
    await startSession();
  } catch (error) {
    useFiles.getState().fail(error instanceof Error ? error.message : String(error));
    return;
  }
  await loadSystem();
  if (useFiles.getState().status !== 'ready') return;
  startPresence();
  startCollab();
  startShellBridge();
}

let booted = false;
const embedded = inArtifact();

function Section({ id, page }: { id: SectionId; page?: OwnPage }) {
  if (page) return <OwnPageView page={page} />;
  switch (id) {
    case 'colors':
      return <Colors />;
    case 'typography':
      return <Typography />;
    case 'spacing':
    case 'radius':
    case 'shadow':
      return <Scale key={id} family={id} />;
    case 'components':
      return <Components />;
    case 'assets':
      return <Assets />;
    case 'files':
      return <Files />;
    default:
      return id.startsWith('family:') ? <Scale key={id} family={id.slice('family:'.length)} /> : <Overview />;
  }
}

export function App() {
  const status = useFiles((s) => s.status);
  const error = useFiles((s) => s.error);
  const section = useView((s) => s.section);
  const { index, tokens, empty, components } = useModel();
  useReadOwnPages();
  const ownPages = useOwnPages();
  const [intake, setIntake] = useState(false);
  const intakeDrop = useRef<((files: File[]) => Promise<void>) | null>(null);
  const readOnly = useFiles((s) => s.readOnly);
  useAnchor();
  const sections: SectionId[] = ['overview', 'colors', 'typography', 'spacing', 'radius', 'shadow',
    ...tokens.extras.map((extra): SectionId => `family:${extra.key}`), ...(listsComponents(components, ownPages) ? ['components' as const] : []), 'assets',
    ...ownPages.map((page) => ownPageSection(page.path))];
  const main = useRef<HTMLElement>(null);
  const commentsAvailable = useComments((s) => s.available);
  const listOpen = useComments((s) => s.listOpen);
  const commenting = useComments((s) => s.on);
  const historyAvailable = useHistory((s) => s.available);
  const historyOpen = useHistory((s) => s.open);
  const aside = collabAside({ available: commentsAvailable, listOpen }, { available: historyAvailable, open: historyOpen });

  useEffect(() => {
    if (!booted) {
      booted = true;
      void boot();
    }
    return installKeyboard();
  }, []);

  useEffect(() => watchPrinting(), []);

  // Safari moves the caret the wrong way at the end of a right-to-left line that ends in a number.
  useEffect(() => (inSafari(window) ? watchTextareaArrows(document) : undefined), []);

  useEffect(() => {
    if (status === 'ready') document.title = index.title || uiText('Design system');
  }, [status, index.title]);

  // Hosted (Google) families the tokens name load in this page and the previews.
  useEffect(() => {
    if (status === 'ready') syncHostedFonts(tokens);
  }, [status, tokens]);

  const trackSection = (): void => {
    const port = main.current;
    if (!port || useView.getState().anchor || useView.getState().section === 'files') return;
    const top = port.getBoundingClientRect().top + 48;
    const sheets = Array.from(port.querySelectorAll<HTMLElement>('[data-system-section]'));
    const current = sheets.filter((sheet) => sheet.getBoundingClientRect().top <= top).at(-1) ?? sheets[0];
    if (current) useView.setState({ section: current.dataset.systemSection as SectionId });
  };

  if (status === 'loading') {
    return (
      <EmptyState icon={<Loader2 className="size-5 animate-spin" />} title={uiText('Opening design system\u2026')}>
        {uiText('Reading the project files.')}
      </EmptyState>
    );
  }
  if (status === 'error') {
    return (
      <EmptyState icon={<TriangleAlert className="size-5" />} title={uiText('Could not open this design system')}>
        <p>{error}</p>
        <Button className="mt-3" onClick={() => location.reload()}>{uiText('Retry')}</Button>
      </EmptyState>
    );
  }
  return (
    <div className="flex h-full flex-col bg-canvas text-fg"
      onDragOver={(event) => {
        if (event.defaultPrevented) return;
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
        else if (!isTextField(event.target)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'none';
        }
      }}
      onDrop={(event) => {
        if (event.defaultPrevented) return;
        if (!event.dataTransfer.types.includes('Files')) {
          if (!isTextField(event.target)) event.preventDefault();
          return;
        }
        event.preventDefault();
        const intakeHandler = section === 'files' ? null : intakeDrop.current;
        const startedIn = section;
        if (readOnly) { explainReadOnly(); return; }
        void droppedBrandFiles(event.dataTransfer).then(async (files) => {
          if (intakeHandler) await intakeHandler(files);
          else goWhereFilesLanded(await importBrandFiles(files), startedIn);
        }).catch(() => toast.add({ title: uiText('Could not read these files') }));
      }}>
      {!embedded && <TopBar />}
      <div data-system-notice="" className="max-h-[40vh] shrink-0 overflow-auto [overflow-wrap:anywhere] empty:hidden">
        <PreviewBar />
        {!embedded && <ReadOnlyBar />}
        <TransferBar />
        <SetupNotice />
        <PipelineBanner />
        <NoticesBar />
        <ConflictBar />
      </div>
      <div className="ds-workspace flex min-h-0 flex-1 flex-col md:flex-row">
        <Nav />
        <main tabIndex={-1}
          data-system-main=""
          onScroll={trackSection}
          ref={main}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto"
          data-commenting={commenting || undefined}
          onClickCapture={commenting ? (event) => {
            const item = event.target instanceof Element && event.target.closest<HTMLElement>('[data-comment-item], [data-comment-badge]');
            if (!item || !event.currentTarget.contains(item)) return;
            const anchor = parseAnchor(item.dataset.commentBadge ?? item.dataset.commentItem ?? '');
            if (!anchor) return;
            event.preventDefault();
            event.stopPropagation();
            useView.getState().setFocus(anchor);
            openComments(anchor);
          } : undefined}
          style={commenting ? ({ '--comment-cursor': COMMENT_CURSOR } as CSSProperties) : undefined}
        >
          <div className="ds-pages mx-auto max-w-[1040px] px-4 pb-32 pt-5 lg:px-10">
            {section === 'files' && <Files />}
            {(section !== 'files' || intake) && sections.map((id) => (
              <div key={id} hidden={section === 'files'} tabIndex={-1} data-system-section={id} id={`ds-page-${id}`} className="ds-sheet mb-5 scroll-mt-5 rounded-xl border border-line bg-surface p-5 lg:p-8">
                {id === 'overview' && (empty || intake) ? <Welcome setIntake={setIntake} intakeDrop={intakeDrop} /> : <Section id={id} page={ownPages.find((page) => ownPageSection(page.path) === id)} />}
              </div>
            ))}
          </div>
        </main>
        {aside === 'history' ? <HistoryAside /> : null}
        <Activity main={main} />
        <CommentsOverlay />
      </div>
      <Composer />
    </div>
  );
}
