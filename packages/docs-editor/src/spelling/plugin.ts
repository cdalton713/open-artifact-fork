/** ProseMirror plugin decorating spelling and mechanical issues and applying quick fixes. */
import { announce } from '@openartifactsai/editor-kit';
import { closeHistory } from 'prosemirror-history';
import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { suggestingNow } from '../suggest/mode.ts';
import { crosses, type KeptFix, keptOf, mapKept, reopened, rowsOf, standing, withKept } from './kept.ts';
import { analyzeDoc, passKey, type SpellingIssue } from './rules.ts';
import { closeFixCard, openFixCard, setBatchCount, setIgnored, useSpelling } from './store.ts';
import { uiText, uiFormat } from '@openartifactsai/ui/language';

export const SPELLING_REFRESH = 'spelling:refresh';

interface PluginState {
  issues: SpellingIssue[];
  decorations: DecorationSet;
  kept: KeptFix[];
}

/** Changes what is kept, by places in the doc before the transaction. */
type KeptChange = (kept: readonly KeptFix[]) => KeptFix[];

export const spellingPluginKey = new PluginKey<PluginState>('spelling');

const issueOf = (fix: KeptFix): SpellingIssue => ({
  id: fix.id,
  kind: fix.kind,
  rule: 'asked',
  label: fix.label,
  from: fix.from,
  to: fix.to,
  word: fix.was,
  suggestions: [fix.now],
  canAddToDictionary: false,
});

function buildState(viewOrDoc: Parameters<typeof analyzeDoc>[0], kept: KeptFix[]): PluginState {
  const { enabled, ignored, dictionary } = useSpelling.getState();
  if (!enabled) return { issues: [], decorations: DecorationSet.empty, kept };
  const byRule = analyzeDoc(viewOrDoc, ignored, dictionary);
  const asked = kept.filter(fix => fix.asked && !ignored.has(fix.key) && standing(fix, viewOrDoc) === 'open' && !byRule.some(issue => crosses(issue, fix)));
  const issues = [...byRule, ...asked.map(issueOf)].sort((a, b) => a.from - b.from);
  const decorations = DecorationSet.create(
    viewOrDoc,
    issues.map(issue =>
      Decoration.inline(issue.from, issue.to, {
        class: issue.kind === 'spelling' ? 'doc-spelling-error' : 'doc-grammar-error',
        'data-spelling-issue': issue.id,
      }),
    ),
  );
  return { issues, decorations, kept };
}

const KEEP = 'spelling:keep';

function changeKept(view: EditorView, change: KeptChange): void {
  view.dispatch(view.state.tr.setMeta(KEEP, change).setMeta('addToHistory', false));
}

export const keptFixesOf = (view: EditorView): KeptFix[] => spellingPluginKey.getState(view.state)?.kept ?? [];

export const mayFix = (view: EditorView): boolean => !view.isDestroyed && view.editable && !suggestingNow();

export function spellingIssuesOf(view: EditorView): SpellingIssue[] {
  return spellingPluginKey.getState(view.state)?.issues ?? [];
}

export function applySpellingFix(view: EditorView, issue: SpellingIssue, replacement: string): boolean {
  if (!mayFix(view) || !spellingIssuesOf(view).includes(issue)) return false;
  const current = view.state.doc.textBetween(issue.from, issue.to);
  if (current !== issue.word) return false;
  const tr = closeHistory(view.state.tr).insertText(replacement, issue.from, issue.to);
  view.dispatch(tr);
  closeFixCard();
  announce(uiFormat`Changed to ${replacement}`);
  view.focus();
  return true;
}

/** Makes the first suggestion of each issue, in one undo step; the comments list keeps them. */
export function makeFixes(view: EditorView, issues: readonly SpellingIssue[]): number {
  if (!mayFix(view)) return 0;
  const { doc } = view.state;
  const ready = issues.filter(issue => issue.suggestions[0] && doc.textBetween(issue.from, issue.to) === issue.word).sort((a, b) => b.from - a.from);
  if (!ready.length) return 0;
  const asked = new Set(keptFixesOf(view).flatMap(fix => (fix.asked ? fix.id : [])));
  const tr = closeHistory(view.state.tr);
  for (const issue of ready) tr.insertText(issue.suggestions[0]!, issue.from, issue.to);
  const made = ready.map(issue => keptOf(issue, 'made', asked.has(issue.id)));
  view.dispatch(tr.setMeta(KEEP, (kept: readonly KeptFix[]) => withKept(kept, made)));
  view.dispatch(closeHistory(view.state.tr));
  closeFixCard();
  return ready.length;
}

/** Leaves the words of `issues` as they are, wherever else the same slip stands too. */
export function passFixes(view: EditorView, issues: readonly SpellingIssue[]): number {
  if (!mayFix(view) || !issues.length) return 0;
  const keys = new Set(issues.map(passKey));
  const before = keptFixesOf(view);
  const passed = spellingIssuesOf(view)
    .filter(issue => keys.has(passKey(issue)))
    .map(issue => keptOf(issue, 'passed', before.some(fix => fix.asked && fix.id === issue.id)));
  changeKept(view, kept => withKept(kept, passed));
  setIgnored(new Set([...useSpelling.getState().ignored, ...keys]));
  return passed.length;
}

/** Takes back what was decided about `ids`, in one undo step; how many could be, since words changed after a fix stay. */
export function undoFixes(view: EditorView, ids: readonly string[]): number {
  if (!mayFix(view)) return 0;
  const rows = rowsOf(keptFixesOf(view), view.state.doc);
  const keys = new Set(rows.flatMap(fix => (fix.verdict === 'passed' && ids.includes(fix.id) ? fix.key : [])));
  const back = rows.filter(fix => ids.includes(fix.id) || (fix.verdict === 'passed' && keys.has(fix.key)));
  if (!back.length) return 0;
  const made = back.filter(fix => fix.verdict === 'made');
  const tr = closeHistory(view.state.tr);
  for (const fix of made.toReversed()) tr.insertText(fix.was, fix.from, fix.to);
  if (!made.length) tr.setMeta('addToHistory', false);
  const gone = new Set(back.map(fix => fix.id));
  view.dispatch(tr.setMeta(KEEP, (kept: readonly KeptFix[]) => reopened(kept, gone)));
  if (made.length) view.dispatch(closeHistory(view.state.tr));
  if (keys.size) setIgnored(new Set([...useSpelling.getState().ignored].filter(key => !keys.has(key))));
  return back.length;
}

/** Adds what the agent found; words a rule or an earlier fix already has stay with those. */
export function addFound(view: EditorView, found: readonly KeptFix[]): void {
  if (!view.isDestroyed && found.length) changeKept(view, kept => [...kept, ...found]);
}

/** Takes up what this session had kept for the doc, with the words that were passed over. */
export function restoreFixes(view: EditorView, kept: readonly KeptFix[]): void {
  if (view.isDestroyed || !kept.length) return;
  changeKept(view, () => [...kept]);
  const passed = kept.flatMap(fix => (fix.verdict === 'passed' ? fix.key : []));
  if (passed.length) setIgnored(new Set([...useSpelling.getState().ignored, ...passed]));
}

export function applyAllQuickFixes(view: EditorView): number {
  if (!mayFix(view)) return 0;
  const issues = spellingIssuesOf(view);
  if (!issues.length) {
    announce(uiText('Nothing to fix'));
    return 0;
  }
  const count = makeFixes(view, issues);
  if (!count) return 0;
  setBatchCount(count);
  announce(fixesMade(count));
  view.focus();
  return count;
}

export const fixesMade = (count: number): string => (count === 1 ? uiText('1 quick fix made') : uiFormat`${count} quick fixes made`);

export function spellingPlugin(): Plugin<PluginState> {
  return new Plugin<PluginState>({
    key: spellingPluginKey,
    state: {
      init(_, state) {
        return buildState(state.doc, []);
      },
      apply(tr, prev, _oldState, newState) {
        const change = tr.getMeta(KEEP) as KeptChange | undefined;
        if (!tr.docChanged && !change && !tr.getMeta(SPELLING_REFRESH)) return prev;
        const kept = change ? change(prev.kept) : prev.kept;
        return buildState(newState.doc, tr.docChanged ? mapKept(kept, tr.mapping) : kept);
      },
    },
    view(editorView) {
      let lastVersion = useSpelling.getState().version;
      const unsub = useSpelling.subscribe(state => {
        if (state.version === lastVersion) return;
        lastVersion = state.version;
        if (!editorView.isDestroyed) {
          editorView.dispatch(editorView.state.tr.setMeta(SPELLING_REFRESH, true).setMeta('addToHistory', false));
        }
      });
      return {
        update(view, previous) {
          if (view.state.doc === previous.doc) return;
          if (useSpelling.getState().batchCount) setBatchCount(null);
          if (useSpelling.getState().active) closeFixCard();
        },
        destroy() {
          unsub();
        },
      };
    },
    props: {
      decorations(state) {
        return spellingPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
      },
      handleClick(view, _pos, event) {
        if (!view.editable || suggestingNow()) return false;
        const target = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-spelling-issue]') : null;
        if (!target) {
          if (useSpelling.getState().active) closeFixCard();
          return false;
        }
        const id = target.dataset.spellingIssue;
        const issue = spellingIssuesOf(view).find(item => item.id === id);
        if (!issue) return false;
        const rect = target.getBoundingClientRect();
        openFixCard(issue, { left: rect.left, top: rect.top, bottom: rect.bottom });
        return false;
      },
    },
  });
}
