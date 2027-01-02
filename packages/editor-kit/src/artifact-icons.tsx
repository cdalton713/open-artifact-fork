/** The artifact icons of the editors' chrome: one per type, drawn as the home page draws them, and artifacts in general. */

import { Link } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@openartifactsai/ui';

const dot = (cx: number, cy: number, r: number): ReactNode => <circle cx={cx} cy={cy} r={r} fill="currentColor" stroke="none" />;

const DRAWINGS: Record<string, ReactNode> = {
  docs: (
    <path d="M12 2.4v2.85a2 2 0 0 0 2 2h2.6M6 2.25h5.6c.4 0 .78.16 1.06.44l3.65 3.65c.28.28.44.66.44 1.06v7.85A2.75 2.75 0 0 1 14 18H6a2.75 2.75 0 0 1-2.75-2.75V5A2.75 2.75 0 0 1 6 2.25Z" />
  ),
  slides: <path d="M1.25 2.75h17.5M2.75 2.75v8.75A2.25 2.25 0 0 0 5 13.75h10a2.25 2.25 0 0 0 2.25-2.25V2.75M10 13.75l-3 4M10 13.75l3 4" />,
  sheets: (
    <>
      <rect x="2.25" y="2.25" width="15.5" height="15.5" rx="3" />
      <path d="M2.25 7.5h15.5M2.25 12.5h15.5M7 2.25v15.5" />
    </>
  ),
  design: (
    <>
      <path d="M10 2.25c-4.75 0-8.5 3.3-8.5 7.6 0 4.5 3.55 8.15 8.2 8.15 3.1 0 5.55-1.25 5.55-3.4 0-1.25-1.15-1.75-1.15-2.8 0-1.2 1.05-1.6 2.25-2.2 1.3-.65 2.15-1.5 2.15-3C18.5 3.95 14.6 2.25 10 2.25Z" />
      {dot(8, 6.6, 1.6)}
      {dot(12.4, 6.9, 1.6)}
      {dot(5.2, 10.3, 1.6)}
    </>
  ),
  'design-system': (
    <>
      <rect x="2.25" y="2.25" width="6.75" height="6.75" rx="1.75" />
      <circle cx="14.4" cy="5.6" r="3.4" />
      <circle cx="5.6" cy="14.4" r="3.4" />
      <rect x="11" y="11" width="6.75" height="6.75" rx="1.75" />
    </>
  ),
  data: (
    <path d="M7 9.75V18M12.5 6.25V18M1.75 16.25V11.5c0-.97.78-1.75 1.75-1.75H7V4c0-.97.78-1.75 1.75-1.75h2c.97 0 1.75.78 1.75 1.75v2.25h3.75c.97 0 1.75.78 1.75 1.75v8.25c0 .97-.78 1.75-1.75 1.75H3.5c-.97 0-1.75-.78-1.75-1.75Z" />
  ),
  whiteboard: (
    <>
      <path d="M11.52 8.25A5 5 0 1 0 8.25 11.52" />
      <rect x="8.25" y="8.25" width="10" height="10" rx="2.25" />
    </>
  ),
  motion: (
    <>
      <path d="M3.75 6.6h2M1.5 10H5M3.75 13.4h2" />
      <circle cx="13.75" cy="10" r="4.75" />
    </>
  ),
  page: (
    <>
      <rect x="2.25" y="3.25" width="15.5" height="13.5" rx="2.75" />
      <path d="M2.25 7.25h15.5M8 10.25l-2 1.75 2 1.75M12 10.25l2 1.75-2 1.75" />
    </>
  ),
};

/** An artifact type's icon: a plain sheet for a type without a drawing, a link where the type is not known. */
export function ArtifactTypeIcon({ type, className }: { type?: string; className?: string }): ReactNode {
  const size = cn('size-4 shrink-0', className);
  if (type === undefined) return <Link aria-hidden="true" className={size} strokeWidth={1.5} />;
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={size}>
      {DRAWINGS[type] ?? <rect x="3" y="3" width="14" height="14" rx="2" />}
    </svg>
  );
}

/** Artifacts in general, whatever their type. */
export function ArtifactsIcon({ className }: { className?: string }): ReactNode {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cn('size-4 shrink-0', className)}>
      <path d="M8.51 17.57L8.46 17.58A2.75 2.75 0 0 1 5.27 15.35L3.89 7.47A2.75 2.75 0 0 1 6.12 4.29L11.04 3.42A2.75 2.75 0 0 1 14.23 5.65L14.41 6.71" />
      <path d="M12.71 6.47L17.67 7.16A2.75 2.75 0 0 1 20.01 10.27L18.89 18.19A2.75 2.75 0 0 1 15.79 20.53L10.83 19.84A2.75 2.75 0 0 1 8.49 16.73L9.61 8.81A2.75 2.75 0 0 1 12.71 6.47Z" />
      {dot(14.25, 13.5, 1.5)}
    </svg>
  );
}
