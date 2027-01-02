/** The toolbar's Export button, with the dialog it opens. */

import { useExportAllowed, ToolButton } from '@openartifactsai/editor-kit/react';
import { uiText } from '../i18n/labels.ts';
import { useExport } from './store.ts';
import { ringPercent, spokenProgress } from './session.ts';
import { Download, Save } from 'lucide-react';
import type { ReactNode } from 'react';
import { useFilm } from '../stores/film.ts';
import { usePopupSide } from '../transport/placement.ts';
import { ExportDialog } from './ExportDialog.tsx';
import { useEffect, useState } from 'react';
import { maybeSession } from '../host/session.ts';
import { closeExport, openExport } from './run.ts';
import * as words from './words.ts';

export function ExportButton(): ReactNode {
  const ready = useFilm((state) => state.stage === 'ready' && state.meta !== null);
  const tipSide = usePopupSide();
  const collapsed = useExport((s) => s.collapsed);
  const percent = useExport((s) => s.collapsed && s.step.kind === 'running' ? ringPercent(s.step.progress) : null);
  const kept = useExport((s) => s.collapsed && (s.step.kind === 'warning' || s.step.kind === 'unsaved' || (s.step.kind === 'failed' && !!s.step.file)));
  const [atFocus, setAtFocus] = useState<number | null>(null);
  const spoken = spokenProgress(atFocus, percent);
  if (atFocus !== null && spoken !== atFocus) setAtFocus(spoken);
  const label = spoken !== null ? uiText('Exporting\u2026 {0}%', spoken) : kept ? uiText('Save file') : words.EXPORT;
  const icon = percent === null ? (kept ? <Save /> : <Download />) : (
    <svg viewBox="0 0 24 24" data-export-progress={percent} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2.5}>
      <circle cx={12} cy={12} r={9} opacity={0.2} />
      <circle cx={12} cy={12} r={9} transform="rotate(-90 12 12)" pathLength={100} strokeDasharray={`${percent} 100`} strokeLinecap="round" />
    </svg>
  );
  const allowed = useExportAllowed(maybeSession()?.downloads) && !maybeSession()?.inline;
  useEffect(() => {
    if (!allowed) closeExport();
  }, [allowed]);
  if (!allowed) return null;
  return (
    <>
      <ToolButton
        label={label}
        onFocus={() => setAtFocus(percent)}
        onBlur={() => setAtFocus(null)}
        tip={percent !== null ? `${uiText('Exporting\u2026 {0}%', percent)} ${uiText('Keep this tab open.')}` : ready || collapsed ? label : words.EXPORT_UNAVAILABLE}
        size="lg"
        tipSide={tipSide}
        disabled={!ready && !collapsed}
        icon={icon}
        onClick={openExport}
      />
      <ExportDialog />
    </>
  );
}
