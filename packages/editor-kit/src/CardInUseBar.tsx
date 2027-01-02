/** What a canvas shows over a live card while the person works in it. Each editor passes its own words. */

import { useEffect, type CSSProperties } from 'react';
import { AppWindow, Clapperboard, FileText, LayoutDashboard, MessageCircle, PenTool, Presentation, Sheet, Shapes, type LucideIcon } from 'lucide-react';
import { announce } from './announce.ts';
import { ArtifactNameButton } from './ArtifactName.tsx';
import { ChromeButton, TipButton, TipGroup } from './chrome.tsx';
import { cn } from '@openartifactsai/ui';

const ICONS: Record<string, LucideIcon> = {
  data: LayoutDashboard,
  design: PenTool,
  docs: FileText,
  motion: Clapperboard,
  sheets: Sheet,
  slides: Presentation,
  whiteboard: Shapes,
};

export interface CardInUseBarProps {
  /** The linked artifact's type. */
  type: string | undefined;
  /** What the person does in the card changes the linked artifact. */
  edits: boolean;
  words: { bar: string; edits: string; comment: string; commentTip: string; done: string };
  /** Starts the bar with the artifact's name, which opens it, in place of the type's icon alone. */
  opens?: { name: string; onOpen(): void };
  onComment?: () => void;
  onDone: () => void;
  /** How the words are read out, where the editor has its own announcer. */
  say?: (text: string) => void;
  className?: string;
  style?: CSSProperties;
}

export function CardInUseBar({ type, edits, words, opens, onComment, onDone, say = announce, className, style }: CardInUseBarProps) {
  const Icon = (type ? ICONS[type] : undefined) ?? AppWindow;
  const said = words.edits;
  useEffect(() => {
    if (edits) say(said);
  }, [edits, said, say]);
  return (
    <div
      role="toolbar"
      aria-label={words.bar}
      data-card-bar=""
      className={cn('pointer-events-auto flex w-max items-center gap-1 rounded-[12px] bg-chrome p-1 text-chrome-fg shadow-chrome', className)}
      style={style}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <TipGroup>
        {opens ? (
          <ArtifactNameButton type={type} {...opens} />
        ) : (
          <span aria-hidden="true" className="grid size-7 place-items-center">
            <Icon className="size-4" />
          </span>
        )}
        {edits ? <span className="whitespace-nowrap pr-1 text-[12px]">{words.edits}</span> : null}
        <span aria-hidden="true" className="h-3.5 w-px bg-chrome-sep" />
        {onComment ? (
          <TipButton tip={words.commentTip} side="top" square aria-label={words.comment} onClick={onComment}>
            <MessageCircle className="size-4" />
          </TipButton>
        ) : null}
        <ChromeButton onClick={onDone}>{words.done}</ChromeButton>
      </TipGroup>
    </div>
  );
}
