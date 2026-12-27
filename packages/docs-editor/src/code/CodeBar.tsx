/**
 * What a code block carries at its corners. A live block has Source (it opens and closes the source under the
 * rendering) with what is wrong beside it, and Copy at the right; its language and Word wrap sit on the open source. A
 * plain block has its language, with Word wrap and Copy at the right. The rest is in the menu of the dots beside the
 * block (dots/BlockDots.tsx).
 */
import { Tip } from '@openartifactsai/editor-kit/react';
import { uiText } from '@openartifactsai/ui/language';
import { Check, ChevronRight, Copy, Expand } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { focusTextIfLost } from '../editor/focus-keys.ts';
import type { CodeBlockView } from './code-view.ts';
import { setLanguage } from './code-actions.ts';
import { LanguageMenu } from './LanguageMenu.tsx';
import { type LiveKind, languageLabel } from './languages.ts';
import { WrapIcon } from './WrapIcon.tsx';

export interface CodeBarProps {
  block: CodeBlockView;
  language: string | null;
  detected: string | null;
  live: LiveKind | null;
  sourceShown: boolean;
  /** The source can't be closed: it is empty, and nothing would show. */
  sourceLocked: boolean;
  /** Where the language goes on an open source. */
  sourceHead: HTMLElement;
  /** The source can't be drawn, or not as it is while it is being typed. */
  status: 'error' | 'held' | null;
  message: string;
  /** Suggested changes are waiting, which the rendering leaves out. */
  showsSaved: boolean;
  canRevert: boolean;
  /** Long lines of the code wrap. */
  wraps: boolean;
  copied: boolean;
  hasText: boolean;
  languagesOpen: boolean;
  writable: boolean;
  hasDiagram: boolean;
}

/** Source works from the keyboard without giving up its focus; Escape and Tab go back to the block, selected whole. */
function SourceButton({ block, open, locked }: { block: CodeBlockView; open: boolean; locked: boolean }): ReactNode {
  const button = useRef<HTMLButtonElement>(null);
  const tabbing = useRef(false);
  // A button that can't be used any more, or is gone, gives the keyboard back to the text.
  useEffect(() => {
    if (locked && document.activeElement === button.current) block.view.focus();
  }, [locked, block]);
  useLayoutEffect(() => {
    const held = button.current;
    return () => {
      if (document.activeElement === held) focusTextIfLost(block.view);
    };
  }, [block]);
  const keys = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) block.toggleSource(false);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      block.selectWhole();
    } else if (event.key === 'Tab' && block.view.editable) {
      event.preventDefault();
      tabbing.current = true;
    }
  };
  return (
    <Tip label={open ? uiText('Hide source') : uiText('Show source')} side="top" disabled={locked}>
      <button
        ref={button}
        type="button"
        className="code-block-toggle"
        aria-expanded={open}
        disabled={locked}
        onMouseDown={event => event.preventDefault()}
        onClick={event => block.toggleSource(event.detail > 0 && document.activeElement !== event.currentTarget)}
        onKeyDown={keys}
        onKeyUp={event => {
          if (event.key !== 'Tab' || !tabbing.current) return;
          tabbing.current = false;
          block.selectWhole();
        }}
        onBlur={() => (tabbing.current = false)}
      >
        <ChevronRight className="code-block-chevron" strokeWidth={1.875} />
        {uiText('Source')}
      </button>
    </Tip>
  );
}

export function CodeBar(props: CodeBarProps): ReactNode {
  const { block, language, detected, live, sourceShown, sourceLocked, sourceHead, status, message, showsSaved, canRevert, wraps, copied, hasText, languagesOpen, writable, hasDiagram } = props;
  const languages = (
    <LanguageMenu
      shown={languageLabel(language, detected)}
      language={language}
      disabled={!writable}
      open={languagesOpen}
      onOpenChange={open => block.openLanguages(open)}
      onPick={next => setLanguage(block.view, block.pos, next)}
      onClosed={() => writable && !block.view.isDestroyed && block.view.focus()}
    />
  );
  const wrapLabel = wraps ? uiText('Disable word wrap') : uiText('Enable word wrap');
  const wrap = hasText && (
    <Tip label={wrapLabel} side="top">
      <button type="button" className="code-block-tool" data-wrap="" aria-label={wrapLabel} onMouseDown={event => event.preventDefault()} onClick={() => block.toggleWrap()}>
        <WrapIcon wraps={wraps} />
      </button>
    </Tip>
  );
  return (
    <>
      {live && (
        <div className="code-block-lead">
          <SourceButton block={block} open={sourceShown} locked={sourceLocked} />
          {showsSaved && <span className="code-block-saved-tag">{uiText('Preview shows the saved version')}</span>}
          <span className="code-block-status" role="status" title={status === 'held' ? message : undefined}>
            {status && <span className="truncate">{status === 'error' ? uiText('error') : '…'}</span>}
            {canRevert && (
              <button
                type="button"
                className="code-block-revert"
                onMouseDown={event => event.preventDefault()}
                onClick={() => block.revert()}
              >
                {uiText('Revert')}
              </button>
            )}
          </span>
        </div>
      )}
      <div className="code-block-head">
        {!live && languages}
        {live && hasDiagram && (
          <Tip label={uiText('View larger')} side="top">
            <button type="button" className="code-block-tool" aria-label={uiText('View larger')} onMouseDown={event => event.preventDefault()} onClick={event => block.viewLarger(event.currentTarget)}>
              <Expand strokeWidth={1.75} />
            </button>
          </Tip>
        )}
        {!live && wrap}
        {hasText && (
          <Tip label={copied ? uiText('Code copied') : uiText('Copy code')} side="top">
            <button type="button" className="code-block-tool" data-copy="" aria-label={uiText('Copy code')} onMouseDown={event => event.preventDefault()} onClick={() => void block.copy()}>
              {copied ? <Check strokeWidth={2.25} /> : <Copy strokeWidth={1.75} />}
            </button>
          </Tip>
        )}
      </div>
      {live &&
        sourceShown &&
        createPortal(
          <>
            {languages}
            {wrap}
          </>,
          sourceHead,
        )}
    </>
  );
}
