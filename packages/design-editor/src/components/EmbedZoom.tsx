/**
 * The zoom controls of a canvas another page shows to read. They show while the person is in the page, on touch
 * screens, and from the first time the person moves the canvas (styles.css).
 */

import { useEffect } from 'react';
import { Minus, Plus, Scan } from 'lucide-react';
import { Card, ChromeButton, Tip, TipGroup } from '@openartifactsai/editor-kit/react';
import { uiText } from '../i18n/locale.ts';
import { cameraMoved } from '../lib/embed-surface.ts';
import { useEmbed } from '../services/embed-surface.ts';
import { pendingFit, zoomStep, zoomToFit } from '../services/viewport.ts';
import { useView } from '../state/view.ts';

export function EmbedZoom() {
  const moved = useEmbed((s) => s.moved);

  useEffect(() => {
    // Where the canvas was fitted; `null` until the first fit.
    let from = pendingFit.current ? null : useView.getState().camera;
    return useView.subscribe((state, previous) => {
      if (state.camera === previous.camera) return;
      // While the person is elsewhere the camera moves only for the page that shows the canvas.
      if (from === null || !useEmbed.getState().here) from = state.camera;
      else if (cameraMoved(from, state.camera)) useEmbed.setState({ moved: true });
    });
  }, []);

  const buttons = [
    ...(moved ? [{ label: uiText('Reset view'), Icon: Scan, press: zoomToFit }] : []),
    { label: uiText('Zoom out'), Icon: Minus, press: () => zoomStep(-1) },
    { label: uiText('Zoom in'), Icon: Plus, press: () => zoomStep(1) },
  ];
  return (
    <TipGroup>
      <div data-embed-zoom="" data-moved={moved ? '' : undefined} data-focus-region="tools" className="pointer-events-none absolute bottom-3 right-3">
        <Card className="h-9 px-1 py-px">
          {buttons.map(({ label, Icon, press }) => (
            <Tip key={label} label={label} side="top">
              <ChromeButton square aria-label={label} onClick={press}>
                <Icon className="size-4" strokeWidth={1.75} />
              </ChromeButton>
            </Tip>
          ))}
        </Card>
      </div>
    </TipGroup>
  );
}
