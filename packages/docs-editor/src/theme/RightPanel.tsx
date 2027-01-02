/**
 * Resizable right-hand inspector panel hosting the Theme and Format tabs.
 */
import { ChromeButton, ChromeMenuItem, PanelEdge, TipButton, ToolButton, usePanelWidth } from '@openartifactsai/editor-kit/react';
import { cn } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { Palette, Redo2, Undo2, X } from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';
import { useDocs } from '../app/store.ts';
import { currentView } from '../editor/format.ts';
import { FormatPanel } from './FormatPanel.tsx';
import { closeRightPanel, openRightPanel, redoThemeChange, themeName, toggleRightPanel, undoThemeChange, useResolvedDocTheme, useThemeUi } from './store.ts';
import { ThemePanel } from './ThemePanel.tsx';

const MIN_WIDTH = 264;
const MAX_WIDTH = 440;

/** What a click leaves the keyboard in: a field, or the button of a menu that is open. */
const KEEPS_KEYBOARD = 'input, select, textarea, [aria-haspopup][aria-expanded="true"]';

/** After a click among the themes the keyboard goes back to the text, so that what is typed next lands there. */
function backToText(event: MouseEvent): void {
  const view = currentView();
  const touch = event.nativeEvent instanceof PointerEvent && event.nativeEvent.pointerType === 'touch';
  if (!event.detail || touch || !view?.editable || !view.state.selection.empty) return;
  if (!document.activeElement?.matches(KEEPS_KEYBOARD)) view.focus();
}

export function RightPanel(): ReactNode {
  const panel = useThemeUi(state => state.panel);
  const canUndo = useThemeUi(state => state.undoStack.length > 0);
  const canRedo = useThemeUi(state => state.redoStack.length > 0);
  const sizing = usePanelWidth('docs.format-panel.width', 304, MIN_WIDTH, MAX_WIDTH, typeof window === 'undefined' ? Infinity : Math.floor(window.innerWidth * 0.5));

  if (panel === 'closed') return null;

  return (
    <aside
      aria-label={panel === 'theme' ? uiText('Theme') : uiText('Format')}
      data-testid="doc-right-panel"
      style={{ width: sizing.width }}
      onClick={panel === 'theme' ? backToText : undefined}
      className="relative flex h-full max-w-full shrink-0 flex-col border-l border-chrome-line bg-chrome text-chrome-fg max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:shadow-chrome-popup"
    >
      <PanelEdge
        label={uiFormat`Resize panel, ${sizing.width} pixels wide`}
        side="left"
        width={sizing.width}
        min={MIN_WIDTH}
        max={MAX_WIDTH}
        onResize={sizing.resize}
        onReset={sizing.reset}
      />
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-chrome-line px-3">
        <div className="flex gap-1" role="tablist" aria-label={uiText('Inspector')}>
          <button
            type="button"
            role="tab"
            aria-selected={panel === 'format'}
            onClick={() => openRightPanel('format')}
            className={cn(
              'rounded-[8px] px-2.5 py-1 text-[13px] font-medium transition-colors',
              panel === 'format' ? 'bg-chrome-hover text-chrome-fg' : 'text-chrome-muted hover:text-chrome-fg',
            )}
          >
            {uiText('Format')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={panel === 'theme'}
            onClick={() => openRightPanel('theme')}
            className={cn(
              'rounded-[8px] px-2.5 py-1 text-[13px] font-medium transition-colors',
              panel === 'theme' ? 'bg-chrome-hover text-chrome-fg' : 'text-chrome-muted hover:text-chrome-fg',
            )}
          >
            {uiText('Theme')}
          </button>
        </div>
        <div className="flex items-center gap-0.5">
          {panel === 'theme' ? (
            <>
              <TipButton square tip={uiText('Undo theme change')} aria-label={uiText('Undo theme change')} disabled={!canUndo} onClick={() => void undoThemeChange()}>
                <Undo2 className="size-3.5" strokeWidth={1.75} />
              </TipButton>
              <TipButton square tip={uiText('Redo theme change')} aria-label={uiText('Redo theme change')} disabled={!canRedo} onClick={() => void redoThemeChange()}>
                <Redo2 className="size-3.5" strokeWidth={1.75} />
              </TipButton>
            </>
          ) : null}
          <ChromeButton square aria-label={uiText('Close panel')} onClick={closeRightPanel}>
            <X className="size-4" strokeWidth={1.75} />
          </ChromeButton>
        </div>
      </div>
      {panel === 'theme' ? <ThemePanel /> : <FormatPanel />}
    </aside>
  );
}

export function FormatFootButton(): ReactNode {
  const writable = useDocs(state => state.writable);
  const open = useThemeUi(state => state.panel !== 'closed');
  if (!writable) return null;
  return (
    <ToolButton
      size="md"
      tipSide="top"
      label={uiText('Format')}
      pressed={open}
      data-testid="pagebar-format"
      icon={<span className="text-[13px] font-semibold leading-none tracking-tight">Aa</span>}
      onClick={() => toggleRightPanel('format')}
    />
  );
}

export function ThemeMoreRow(): ReactNode {
  const writable = useDocs(state => state.writable);
  const resolved = useResolvedDocTheme();
  if (!writable) return null;
  return (
    <ChromeMenuItem icon={<Palette className="size-4" strokeWidth={1.75} />} onSelect={() => openRightPanel('theme')}>
      <span className="flex min-w-0 items-center gap-3" data-testid="doc-theme-row">
        <span className="flex-1">{uiText('Theme')}</span>
        <span className="max-w-28 truncate text-[12px] text-chrome-muted">{themeName(resolved)}</span>
      </span>
    </ChromeMenuItem>
  );
}
