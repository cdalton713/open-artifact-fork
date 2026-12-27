/** Which live blocks show their source, remembered per block while the page is open, and the diagram opened on its own. */
import { create } from 'zustand';
import type { Size } from './diagram-zoom.ts';

/** A diagram opened on its own: its drawing as it was then, its full size, and the button that opened it. */
export interface DiagramOpen {
  serial: number;
  html: { __html: string };
  drawing: Size;
  from: HTMLElement;
}

interface CodeBlocksState {
  sourceOpen: Readonly<Record<string, boolean>>;
  diagram: DiagramOpen | null;
}

export const useCodeBlocks = create<CodeBlocksState>(() => ({ sourceOpen: {}, diagram: null }));

export const sourceOpen = (key: string): boolean => useCodeBlocks.getState().sourceOpen[key] === true;

export function setSourceOpen(key: string, open: boolean): void {
  useCodeBlocks.setState(state => ({ sourceOpen: { ...state.sourceOpen, [key]: open } }));
}

let serial = 0;

export function openDiagram(html: string, drawing: Size, from: HTMLElement): void {
  useCodeBlocks.setState({ diagram: { serial: ++serial, html: { __html: html }, drawing, from } });
}

export const closeDiagram = (): void => useCodeBlocks.setState({ diagram: null });
