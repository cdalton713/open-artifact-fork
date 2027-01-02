import { parseDcDocument } from '@openartifactsai/dc';
import { retainedTweaks } from '../lib/tweak-values.ts';
import { useDocument } from '../state/document.ts';
import { useView, type ViewState } from '../state/view.ts';

// A history restore first drains the edits that belong to the version being left.
export async function settlePreviews(): Promise<void> {
  const previews = useView.getState().overrides;
  await Promise.allSettled(Object.keys(previews).map(saveDefaults));
  for (const [path, values] of Object.entries(previews)) {
    const view = useView.getState();
    if (view.overrides[path] === values) view.clearOverrides(path);
  }
}

function activeBoard(view: ViewState): string | null {
  const { focused, selection } = view;
  if (focused) return focused;
  if (selection.kind === 'elements') return selection.board;
  if (selection.kind === 'objects' && selection.boards.length === 1) return selection.boards[0]!;
  return null;
}

interface SaveOptions {
  settle(): Promise<void>;
  written(board: string, before: string, after: string): void;
}

let saveOne: (path: string, manual: boolean) => Promise<void> = async () => {};
let stop: (() => void) | undefined;

export function saveDefaults(path: string): Promise<void> {
  return saveOne(path, true);
}

/** The editor may leave a component frame before its last input has been saved. */
export function watchPreviews({ settle, written }: SaveOptions): void {
  stop?.();
  useView.setState({ overrides: {} });
  const pending = new Map<string, Promise<void>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false;

  function clear(path: string): void {
    clearTimeout(timers.get(path));
    timers.delete(path);
  }
  function later(path: string, requested = Date.now(), manual = false): void {
    clear(path);
    if (!useView.getState().overrides[path]) return;
    timers.set(path, setTimeout(() => {
      timers.delete(path);
      void queue(path, manual, requested);
    }, 400));
  }
  function queue(path: string, manual: boolean, requested = Date.now()): Promise<void> {
    clear(path);
    const run = async (): Promise<void> => {
      if (closed || !useView.getState().overrides[path]) return;
      await settle();
      const doc = useDocument.getState();
      const view = useView.getState();
      const changes = view.overrides[path];
      const before = doc.boards[path]?.source;
      if (closed || !before || !changes || doc.readOnly || doc.trash.includes(path)) return;
      if (!manual && !document.hidden && activeBoard(view) === path && view.panel === 'tweaks' && view.panelOpen) return;
      if (view.textEdit?.board === path && Date.now() - requested < 15_000) {
        later(path, requested, manual);
        return;
      }
      const values = retainedTweaks(changes, parseDcDocument(before).props);
      if (!Object.keys(values).length) return view.clearOverrides(path);
      const result = doc.editBoard(path, { kind: 'props', values });
      if (!result) return;
      written(path, before, result.source);
      await settle();
    };
    const job = (pending.get(path) ?? Promise.resolve()).then(run, run);
    pending.set(path, job);
    const finish = (): void => { if (pending.get(path) === job) pending.delete(path); };
    job.then(finish, finish);
    return job;
  }
  saveOne = queue;
  const unwatchView = useView.subscribe((next, previous) => {
    if (next.overrides !== previous.overrides) {
      for (const path of timers.keys()) if (!next.overrides[path]) clear(path);
    }
    if (next.selection === previous.selection && next.focused === previous.focused && next.panel === previous.panel && next.panelOpen === previous.panelOpen) return;
    const path = activeBoard(previous);
    const current = activeBoard(next);
    if (path && (path !== current || !next.panelOpen || next.panel !== 'tweaks')) later(path);
    if (current && next.panelOpen && next.panel === 'tweaks') clear(current);
  });
  const unwatchDoc = useDocument.subscribe((doc, previous) => {
    if (doc.boards === previous.boards && doc.readOnly === previous.readOnly) return;
    const view = useView.getState();
    for (const [path, values] of Object.entries(view.overrides)) {
      const source = doc.boards[path]?.source;
      const before = previous.boards[path]?.source;
      if (doc.readOnly || !source) {
        clear(path);
        view.clearOverrides(path);
      } else if (source !== before) {
        const remaining = retainedTweaks(values, parseDcDocument(source).props, before ? parseDcDocument(before).props : null);
        if (!Object.keys(remaining).length) view.clearOverrides(path);
        else useView.setState(s => ({ overrides: { ...s.overrides, [path]: remaining } }));
      }
    }
  });
  const leave = (): void => {
    if (document.hidden) for (const path of Object.keys(useView.getState().overrides)) void queue(path, false);
  };
  document.addEventListener('visibilitychange', leave);
  stop = () => {
    closed = true;
    unwatchView();
    unwatchDoc();
    document.removeEventListener('visibilitychange', leave);
    for (const path of timers.keys()) clear(path);
  };
}
