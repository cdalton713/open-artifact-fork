/** The name of an artifact dragged from the stage over the slide list, beside the pointer. */

import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArtifactName } from '@openartifactsai/editor-kit/react';
import { artifactName } from '../lib/artifact-words.ts';
import { useCardInfo } from '../services/linked-artifacts.ts';
import { useStageGesture } from './stage/store.ts';

/** How far right of and below the pointer it is, px. */
const BESIDE = 12;

export function CarriedCard(): ReactNode {
  const carry = useStageGesture((s) => s.carry);
  const info = useCardInfo(carry?.href);
  if (!carry) return null;
  return createPortal(
    <div
      aria-hidden="true"
      className="pointer-events-none fixed z-50 rounded-control bg-chrome px-2 py-1 text-[12px] text-chrome-fg shadow-popup ring-1 ring-chrome-line"
      style={{ left: carry.x + BESIDE, top: carry.y + BESIDE }}
    >
      <ArtifactName type={info?.type} name={artifactName(info)} />
    </div>,
    document.body,
  );
}
