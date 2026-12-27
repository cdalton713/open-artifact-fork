/** A code block's language, and the menu it is changed with: detect it, the languages that are drawn, then the rest. */
import { ChromeMenu, ChromeMenuItem, ChromeMenuSeparator } from '@openartifactsai/editor-kit/react';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { Network, Sigma, StickyNote, TableProperties } from 'lucide-react';
import { Fragment, type ReactNode, useEffect, useRef } from 'react';
import { CODE_LANGUAGES, type LiveKind, findLanguage, liveKind } from './languages.ts';

const LOOK = { className: 'size-4 text-chrome-fg', strokeWidth: 1.5 };
const ICONS: Record<LiveKind, ReactNode> = {
  csv: <TableProperties {...LOOK} transform="scale(-1 1)" />,
  latex: <Sigma {...LOOK} />,
  markdown: <StickyNote {...LOOK} transform="scale(1 -1)" />,
  mermaid: <Network {...LOOK} />,
};

const LISTED = CODE_LANGUAGES.filter(language => !language.unlisted);

export interface LanguageMenuProps {
  /** What the button reads, e.g. `Python` or `auto (python)`. */
  shown: string;
  /** The stored language (null for auto). */
  language: string | null;
  disabled: boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
  onPick(language: string | null): void;
  onClosed(): void;
}

/** The menu opens with its current row in sight and under the keyboard. Every label starts after the icons' column. */
function Rows({ language, onPick }: Pick<LanguageMenuProps, 'language' | 'onPick'>): ReactNode {
  const list = useRef<HTMLDivElement>(null);
  const current = language === null ? null : (findLanguage(language)?.key ?? language);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const rows = list.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]');
      const row = rows?.[current === null ? 0 : LISTED.findIndex(each => each.key === current) + 1];
      row?.scrollIntoView({ block: 'nearest' });
      row?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [current]);
  return (
    <div ref={list} role="presentation" className="code-language-rows">
      <ChromeMenuItem checked={current === null} checkAt="end" icon={<span />} onSelect={() => onPick(null)}>
        {uiText('auto')}
      </ChromeMenuItem>
      {LISTED.map(({ key, label }, at) => {
        const kind = liveKind(key);
        return (
          <Fragment key={key}>
            {!kind && at > 0 && liveKind(LISTED[at - 1]!.key) && <ChromeMenuSeparator />}
            <ChromeMenuItem checked={current === key} checkAt="end" icon={kind ? ICONS[kind] : <span />} onSelect={() => onPick(key)}>
              {label}
            </ChromeMenuItem>
          </Fragment>
        );
      })}
    </div>
  );
}

export function LanguageMenu({ shown, language, disabled, open, onOpenChange, onPick, onClosed }: LanguageMenuProps): ReactNode {
  const button = (
    <button type="button" className="code-block-language" aria-label={uiFormat`Language, ${shown}`} aria-disabled={disabled || undefined} onMouseDown={event => event.preventDefault()}>
      <span className="truncate">{shown}</span>
    </button>
  );
  if (disabled) return button;
  return (
    <ChromeMenu open={open} onOpenChange={onOpenChange} align="start" sideOffset={4} label={uiText('Language')} className="overflow-hidden !p-0" finalFocus={false} onClosed={onClosed} trigger={button}>
      <Rows language={language} onPick={onPick} />
    </ChromeMenu>
  );
}
