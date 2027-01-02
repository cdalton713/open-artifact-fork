/**
 * The library asks its own window for a clean view of the chosen or first visible artboard; a chat card's picture names
 * the artboard it wants (`detail.board`).
 */
import { useEffect, useState } from 'react';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';
import { shownOnCanvas } from '../lib/prototype-screens.ts';
import { firstCover, topRows } from '../lib/board-chrome.ts';
import { BoardFrame } from './BoardFrame.tsx';

export function useThumbnail() {
  const page = useView(s => s.page);
  const screen = useView(s => s.screen?.file ?? null);
  const [board, setBoard] = useState<string>();
  const path = useDocument(({ canvas }) => {
    const explicit = board ?? canvas.cover;
    if (explicit && canvas.boards[explicit]) return explicit;
    return firstCover(canvas, shownOnCanvas(canvas, page, screen).boards) ?? firstCover(canvas, canvas.order);
  });
  const [pixels, setPixels] = useState<number>();
  const [requested, request] = useState(false);
  useEffect(() => {
    const show = (event: Event) => {
      const named: unknown = (event as CustomEvent<{ board?: unknown } | null>).detail?.board;
      if (typeof named === 'string' && Object.hasOwn(useDocument.getState().canvas.boards, named)) {
        setBoard(named);
        setPixels(undefined);
      } else if (matchMedia('(max-width: 599px), (pointer: coarse)').matches) setPixels(1_500_000);
      request(true);
    };
    document.addEventListener('showthumbnailframe', show, true);
    return () => document.removeEventListener('showthumbnailframe', show, true);
  }, []);
  return { path, requested, pixels };
}

export function Thumbnail({ path, pixels }: { path: string; pixels?: number }) {
  const entry = useDocument(s => s.canvas.boards[path]);
  const ready = useView(s => s.frames[path]?.booted || s.frames[path]?.preview);
  if (!entry) return null;
  const height = pixels ? topRows(entry, pixels) ?? entry.h : entry.h;
  const scale = Math.min(innerWidth / entry.w, innerHeight / height);
  return (
    <div data-design-cover={ready ? 'ready' : 'loading'} style={{ width: entry.w, height, transformOrigin: '0 0', transform: `scale(${scale})` }}>
      <BoardFrame path={path} width={entry.w} height={height} mode="static" interactive={false} tabSkips />
    </div>
  );
}
