/**
 * What the Share dialog's pages are made of: the title row (with Back on a page behind another), the part under it that
 * scrolls, a group's heading, a row with a framed icon, and a row of the dialog's foot, which opens a page.
 */

import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react';
import { IconButton, cn } from '@openartifactsai/ui';
import { t } from '../../../lib/i18n.ts';
import { useShell } from '../../store.ts';

/**
 * A page's title row, which stays in place while the page scrolls. `children`: its own controls, before Close.
 * The dialog gives the title the focus when it opens.
 */
export function PanelHeader({ title, onBack, back, backDisabled, headingRef, children }: {
  title: string;
  onBack?: (() => void) | undefined;
  back?: Record<`data-${string}`, string> | undefined;
  backDisabled?: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) {
  return (
    <div data-share-head="" className="mb-2 flex shrink-0 items-start gap-1 px-6 pb-2 pt-6 max-sm:mb-0 max-sm:px-4 max-sm:pt-4">
      {onBack ? <IconButton size="sm" label={t('detailsBack')} icon={<ChevronLeft className="size-[17px] text-fg rtl:rotate-180" />} noTooltip className="-ms-1 hover:bg-line!" data-share-back="" {...back} disabled={backDisabled} onClick={onBack} /> : null}
      <h2 ref={headingRef} tabIndex={-1} dir="auto" title={title} data-share-title="" className="m-0 min-w-0 flex-1 truncate pb-[3px] pt-px text-[15px] font-medium leading-5 outline-none">
        {title}
      </h2>
      {children}
      <IconButton size="sm" label={t('close')} icon={<X className="size-[17px] text-fg" />} noTooltip className="-me-1 hover:bg-line!" onClick={() => useShell.getState().closeShare()} />
    </div>
  );
}

/** The part of a page that scrolls, under its title row. */
export const PanelBody = forwardRef<HTMLDivElement, { children: ReactNode } & Partial<Record<`data-${string}`, string>>>(function PanelBody({ children, ...data }, ref) {
  return (
    <div ref={ref} data-share-body="" {...data} className="scroll-edges min-h-0 flex-auto overflow-auto overscroll-contain px-6 pb-6 pt-2 max-sm:px-4 max-sm:pb-4">
      {children}
    </div>
  );
});

/** A group's heading and its rows. */
export function RowGroup({ id, label, children, ...data }: { id: string; label: string; children: ReactNode } & Record<`data-${string}`, string>) {
  return (
    <section aria-labelledby={id} className="mt-4 first:mt-0" {...data}>
      <h3 id={id} className="m-0 text-note font-normal text-fg-muted">
        {label}
      </h3>
      <RowList className="mt-1">{children}</RowList>
    </section>
  );
}

/** Rows whose fill reaches past the page's own edges, to its foot when they are the last thing on it. */
export function RowList({ className, children, ...data }: { className?: string; children: ReactNode } & Partial<Record<`data-${string}`, string>>) {
  return (
    <div className={cn('-mx-2 last:-mb-2', className)} {...data}>
      {children}
    </div>
  );
}

const ROW_FRAME = 'flex w-full items-center gap-2 rounded-lg px-2 text-start';
const ROW_PRESS = 'outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:opacity-45 disabled:hover:bg-transparent';

/** A row's framed icon. */
export function RowTile({ children, dashed }: { children: ReactNode; dashed?: boolean }) {
  return <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg border border-line bg-surface', dashed && 'border-dashed')}>{children}</span>;
}

/** A row that does one thing when pressed. `children`: its words; `trailing`: what the press leads to. */
export function PanelRow({ icon, dashed, trailing, className, children, ...button }: { icon: ReactNode; dashed?: boolean; trailing?: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement> & Partial<Record<`data-${string}`, string>>) {
  return (
    <button type="button" className={cn(ROW_FRAME, ROW_PRESS, 'min-h-11 py-1.5 font-medium', className)} {...button}>
      <RowTile dashed={!!dashed}>{icon}</RowTile>
      {children}
      {trailing}
    </button>
  );
}

/** A row with a button of its own at its end. */
export function PanelLine({ icon, action, children }: { icon: ReactNode; action: ReactNode; children: ReactNode }) {
  return (
    <div className={cn(ROW_FRAME, 'min-h-11 py-1.5')}>
      <RowTile>{icon}</RowTile>
      <span dir="auto" className="min-w-0 flex-1 truncate font-medium">
        {children}
      </span>
      {action}
    </div>
  );
}

/** At the end of a row that opens a page. */
export const OPENS = <ChevronRight aria-hidden className="-me-px size-[17px] shrink-0 rtl:rotate-180" />;

/** A row that opens a page of the panel; `step` names the page. */
export function StepRow({ step, icon, label, disabled, onOpen }: { step: string; icon: ReactNode; label: string; disabled?: boolean; onOpen: () => void }) {
  return (
    <button type="button" data-share-step={step} disabled={disabled} className={cn(ROW_FRAME, ROW_PRESS, 'min-h-10 gap-3 py-1')} onClick={onOpen}>
      <span className="grid size-8 shrink-0 place-items-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {OPENS}
    </button>
  );
}
