/** What each block shows, remembered while the page is open (its source, its long lines), and the diagram opened on its own. */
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
  /** Blocks told to wrap their long lines, or not to. */
  wrap: Readonly<Record<string, boolean>>;
  diagram: DiagramOpen | null;
}

export const useCodeBlocks = create<CodeBlocksState>(() => ({ sourceOpen: {}, wrap: {}, diagram: null }));

export const sourceOpen = (key: string): boolean => useCodeBlocks.getState().sourceOpen[key] === true;

export function setSourceOpen(key: string, open: boolean): void {
  useCodeBlocks.setState(state => ({ sourceOpen: { ...state.sourceOpen, [key]: open } }));
}

/** A block that is no longer drawn keeps nothing: drawn again, its source starts closed. */
export function forgetSource(key: string): void {
  useCodeBlocks.setState(state => {
    const { [key]: _gone, ...rest } = state.sourceOpen;
    return { sourceOpen: rest };
  });
}

/** What a block was told about its long lines; undefined while it does as the screen asks. */
export const wrapChosen = (key: string): boolean | undefined => useCodeBlocks.getState().wrap[key];

export function setWrap(key: string, wrap: boolean): void {
  useCodeBlocks.setState(state => ({ wrap: { ...state.wrap, [key]: wrap } }));
}

let serial = 0;

export function openDiagram(html: string, drawing: Size, from: HTMLElement): void {
  useCodeBlocks.setState({ diagram: { serial: ++serial, html: { __html: html }, drawing, from } });
}

export const closeDiagram = (): void => useCodeBlocks.setState({ diagram: null });
