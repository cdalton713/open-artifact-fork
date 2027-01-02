/**
 * The Share panel's Export page, and the page behind it for the rest.
 *
 * - **Export**: "Download as" with the first three formats, one row per format; "Send to" with the places set up for this
 *   artifact (./SendTo.tsx) and the host's own; then the row that opens the other page.
 * - **More formats and apps**: the other formats, the whole folder as a zip among them, then the services a doc can be
 *   sent to that are not set up yet.
 *
 * Pressing a format exports it as the page would by itself. One with several variants also has a menu at its end that
 * lists them all, and picking one exports that.
 */

import type { HostDestination } from '@openartifactsai/protocol';
import { ArrowDownToLine, ArrowUpRight, ChevronDown, Code, Copy, File, FileText, Folder, Image, LayoutGrid, Presentation, Video } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { IconButton, cn, toast } from '@openartifactsai/ui';
import { formatKind, type FormatKind } from '../../../lib/format.ts';
import { t } from '../../../lib/i18n.ts';
import { cloudMayExport, downloadArchive, sendToDestination } from '../../actions.ts';
import { command, exportFormat } from '../../bridge.ts';
import { useAgentName } from '../../hooks.ts';
import { whyText } from '../../labels.ts';
import { DOWNLOADS_SHOWN, exportFormats, offersArchive, type ExportEntry } from '../../model.ts';
import { maySend } from '../../send.ts';
import { useBoot, useShell } from '../../store.ts';
import { OPENS, PanelRow, RowGroup, RowList } from './PanelRows.tsx';
import { PanelMenu, type PanelMenuItem } from './parts.tsx';
import { ConnectGroup, SendRows } from './SendTo.tsx';

/** A coloured file tile. */
function FileTile({ color, text, size, y }: { color: string; text: string; size: number; y: number }) {
  return (
    <svg viewBox="0 0 22 22" width="20" height="20" aria-hidden="true">
      <rect width="22" height="22" rx="5" fill={color} />
      <text x="11" y={y} textAnchor="middle" fontSize={size} fontWeight="700" fontFamily="ui-sans-serif, system-ui, sans-serif" fill="#fff">
        {text}
      </text>
    </svg>
  );
}

const FORMAT_ICON: Record<FormatKind, ReactNode> = {
  folder: <Folder className="size-[18px]" />,
  pdf: <FileTile color="#e0342b" text="PDF" size={8} y={14.6} />,
  document: <FileTile color="#2b579a" text="W" size={11} y={15.4} />,
  slides: <Presentation className="size-[18px]" />,
  spreadsheet: <FileTile color="#1d7044" text="X" size={11} y={15.4} />,
  image: <Image className="size-[18px]" />,
  html: <Code className="size-[18px]" />,
  video: <Video className="size-[18px]" />,
  text: <FileText className="size-[18px]" />,
  file: <File className="size-[18px]" />,
};

/** What a press leads to: a file, a dialog first, the clipboard, or the browser's print dialog. */
type Outcome = 'download' | 'ask' | 'copy' | 'print';

const OUTCOME_ICON: Record<Outcome, ReactNode> = {
  download: <ArrowDownToLine className="size-[18px] shrink-0" />,
  ask: OPENS,
  copy: <Copy className="size-[18px] shrink-0" />,
  print: null,
};

interface DownloadRowProps {
  kind: FormatKind;
  label: string;
  /** The variant a press exports, when the format has several. */
  choice?: string | undefined;
  /** More about the export: its tooltip, and read out after the name. */
  about?: string | undefined;
  disabled?: boolean | undefined;
  /** Why it is disabled. */
  reason?: string | undefined;
  outcome: Outcome;
  options?: PanelMenuItem[] | undefined;
  onPick: () => void;
}

/** One format: a press exports it, and with several variants the menu at its end lists them. */
function DownloadRow({ kind, label, choice, about, disabled, reason, outcome, options, onPick }: DownloadRowProps) {
  const id = useId();
  const words = (disabled ? reason : undefined) ?? about;
  return (
    <div className="relative">
      <PanelRow
        icon={FORMAT_ICON[kind]}
        trailing={OUTCOME_ICON[outcome]}
        data-export-row={label}
        disabled={disabled}
        title={words}
        aria-describedby={words ? id : undefined}
        onClick={() => {
          useShell.getState().closeShare();
          onPick();
        }}
      >
        <span className={cn('flex min-w-0 flex-1 items-baseline gap-2', options && 'pe-8')}>
          <span className="shrink-0 truncate">{label}</span>
          {choice ? (
            <span data-export-choice="" className="min-w-0 truncate text-note font-normal text-fg-muted">
              {choice}
            </span>
          ) : null}
        </span>
      </PanelRow>
      {words ? (
        <span id={id} className="sr-only">
          {words}
        </span>
      ) : null}
      {options ? (
        <span className="absolute inset-y-0 end-8 flex items-center">
          <PanelMenu
            items={options}
            trigger={<IconButton label={t('exportOptionsOf', { format: label })} title={t('exportOptionsOf', { format: label })} noTooltip data-export-options={label} icon={<ChevronDown className="size-4" />} />}
          />
        </span>
      ) : null}
    </div>
  );
}

const outcomeOf = (entry: ExportEntry): Outcome => (entry.more ? 'ask' : entry.copies ? 'copy' : entry.prints ? 'print' : 'download');

/** Older editors have no check of their own: whether a site's visitor may export is asked before their command goes. */
async function exportByLabel(label: string, cloud: boolean): Promise<void> {
  if (cloud) {
    try {
      if (!(await cloudMayExport())) return void toast.add({ title: t('exportDenied'), type: 'error' });
    } catch {
      return void toast.add({ title: t('exportCheckFailed'), type: 'error' });
    }
  }
  command({ cmd: 'export', label });
}

/** A type server's own Shell has the folder's zip at an address beside the page. */
function downloadStandaloneArchive(): void {
  const link = document.createElement('a');
  link.href = new URL('_api/frame/archive', location.href).href;
  link.download = '';
  link.click();
}

/** Every download, in order: the page's formats, or an older page's own list, then the whole folder. */
function useDownloads(): (DownloadRowProps & { key: string })[] {
  const boot = useBoot();
  const report = useShell((state) => state.report);
  const listed = useShell((state) => state.share.exports);
  const agent = useAgentName();
  const reasonOf = (entry: ExportEntry): string | undefined => entry.disabledReason ?? whyText(entry.why, agent);
  const formats = exportFormats(report).map(({ format, name, pick, options }) => {
    // The format's own line is on its row: in the menu, only words that tell the variants apart.
    const told = options.some((entry) => entry.description !== pick.description);
    return {
      key: format,
      kind: formatKind(pick.kind),
      label: name,
      choice: options.length && !pick.disabled ? pick.option : undefined,
      about: pick.description ?? (pick.prints ? t('printDescription') : pick.interactive ? t('exportOptions') : undefined),
      disabled: pick.disabled,
      reason: reasonOf(pick),
      outcome: outcomeOf(pick),
      options:
        options.length && !pick.disabled
          ? options.map((entry) => ({
              key: entry.key,
              label: entry.option ?? entry.name,
              sub: told ? entry.description : undefined,
              disabled: entry.disabled,
              reason: entry.disabled ? reasonOf(entry) : undefined,
              run: () => {
                useShell.getState().closeShare();
                exportFormat(entry);
              },
            }))
          : undefined,
      onPick: () => exportFormat(pick),
    };
  });
  const older = formats.length || !report.exports ? [] : (listed ?? []).map((item) => ({
    key: `listed:${item.label}`,
    kind: formatKind(item.label),
    label: item.label,
    about: item.description,
    disabled: item.disabled,
    reason: item.disabledReason,
    outcome: item.more ? ('ask' as const) : ('download' as const),
    onPick: () => void exportByLabel(item.label, !!boot.cloud),
  }));
  const standalone = boot.typeServer;
  const archive = standalone ? (standalone.role === 'owner' && boot.type === 'docs' ? downloadStandaloneArchive : null) : offersArchive(report) ? () => void downloadArchive() : null;
  return [
    ...formats,
    ...older,
    ...(archive ? [{ key: 'folder', kind: 'folder' as const, label: t('archiveLabel'), about: t('archiveDescription'), outcome: 'download' as const, onPick: archive }] : []),
  ];
}

const NO_DESTINATIONS: HostDestination[] = [];

/** The Export page's groups. */
export function ExportPage() {
  const downloads = useDownloads();
  const heading = useId();
  const sendHeading = useId();
  const boot = useBoot();
  const report = useShell((state) => state.report);
  const listing = useShell((state) => state.share.exports === null && !!state.report.exports && !state.report.formats?.length);
  const targets = useShell((state) => state.send.targets);
  const agent = useAgentName();
  // A declared host's own places to send an export to (never on a cloud host or a type server's own Shell).
  const destinations = useShell((state) => (state.host?.declared && !boot.cloud && !boot.typeServer ? state.host.destinations : NO_DESTINATIONS));
  return (
    <>
      {report.hasContent === false ? <p className="mb-4 mt-0 text-note text-fg-muted">{t('nothingToExport')}</p> : null}
      <RowGroup id={heading} label={t('exportDownloads')} data-export-downloads="">
        {listing ? <div className="px-2 py-2 text-note text-fg-muted">{t('loading')}</div> : null}
        {downloads.slice(0, DOWNLOADS_SHOWN).map(({ key, ...row }) => (
          <DownloadRow key={key} {...row} />
        ))}
      </RowGroup>
      {targets?.length || destinations.length ? (
        <RowGroup id={sendHeading} label={t('sendOutGroup')} data-send-group="">
          <SendRows />
          {destinations.map((destination) => (
            <PanelRow
              key={destination.id}
              icon={FORMAT_ICON.file}
              trailing={<ArrowUpRight className="size-[18px] shrink-0" />}
              data-export-row={destination.label}
              title={t('destinationDescription', { agent })}
              onClick={() => {
                useShell.getState().closeShare();
                void sendToDestination(destination, agent);
              }}
            >
              <span dir="auto" className="min-w-0 flex-1 truncate">
                {destination.label}
              </span>
            </PanelRow>
          ))}
        </RowGroup>
      ) : null}
      {downloads.length > DOWNLOADS_SHOWN || targets ? (
        <RowList className="mt-4">
          <PanelRow icon={<LayoutGrid className="size-[18px]" />} trailing={OUTCOME_ICON.ask} data-share-step="more" onClick={() => useShell.getState().setSharePage('more')}>
            <span className="min-w-0 flex-1 truncate">{moreTitle(maySend(boot, report))}</span>
          </PanelRow>
        </RowList>
      ) : null}
    </>
  );
}

/** What the page with the rest is called: it has apps too for an artifact that can be sent somewhere. */
export const moreTitle = (sends: boolean): string => t(sends ? 'exportMoreApps' : 'exportMore');

/** The page with the rest: the other formats, then the services not set up yet. */
export function MorePage() {
  const downloads = useDownloads().slice(DOWNLOADS_SHOWN);
  const targets = useShell((state) => state.send.targets);
  return (
    <>
      {downloads.length ? (
        <RowList data-export-downloads="more">
          {downloads.map(({ key, ...row }) => (
            <DownloadRow key={key} {...row} />
          ))}
        </RowList>
      ) : null}
      {targets ? <ConnectGroup targets={targets} /> : null}
    </>
  );
}
