/** The zoom menu in the page's top right card: Fit, the zoom steps, and Find and replace. */
import { announce } from '@openartifactsai/editor-kit';
import { ChromeButton, ChromeMenu, ChromeMenuItem, ChromeMenuSeparator, MOD } from '@openartifactsai/editor-kit/react';
import { ChevronDown, Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { useDocs } from '../app/store.ts';
import { openFind } from '../find/controller.ts';
import { type Zoom, ZOOM_STEPS, setZoom, useZoom, zoomLabel } from './zoom.ts';

function pick(zoom: Zoom): void {
  setZoom(zoom);
  const { fit } = useZoom.getState();
  announce(`Zoom ${zoomLabel(zoom, fit)}`);
}

export function ZoomControl(): ReactNode {
  const ready = useDocs(state => state.phase.kind === 'ready');
  const zoom = useZoom(state => state.zoom);
  const fit = useZoom(state => state.fit);
  if (!ready) return null;
  const label = zoomLabel(zoom, fit);
  const trigger = (
    <ChromeButton aria-label={`Zoom, ${label}`} className="gap-1 px-2 tabular-nums data-[popup-open]:bg-chrome-hover" data-testid="doc-zoom">
      <span>{label}</span>
      <ChevronDown className="size-3.5 opacity-60" strokeWidth={1.75} />
    </ChromeButton>
  );
  return (
    <ChromeMenu trigger={trigger} tip={{ label: 'Zoom' }} align="end">
      <div role="group" aria-label="Zoom">
        <ChromeMenuItem checked={zoom === 'fit'} onSelect={() => pick('fit')}>
          Fit
        </ChromeMenuItem>
        {ZOOM_STEPS.map(step => (
          <ChromeMenuItem key={step} checked={zoom === step} onSelect={() => pick(step)}>
            {`${step}%`}
          </ChromeMenuItem>
        ))}
      </div>
      <ChromeMenuSeparator />
      <ChromeMenuItem icon={<Search className="size-4" strokeWidth={1.5} />} shortcut={`${MOD}F`} onSelect={() => setTimeout(() => openFind('replace'), 0)}>
        Find and replace
      </ChromeMenuItem>
    </ChromeMenu>
  );
}
