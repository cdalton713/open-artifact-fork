/**
 * What the dots of a code block offer: Comment and a reaction; a picture of a diagram, the code, the language; Delete.
 * A reader is offered what they may do.
 */
import { ChromeMenuItem, ChromeMenuSeparator, useExportAllowed } from '@openartifactsai/editor-kit/react';
import { uiText } from '@openartifactsai/ui/language';
import { Fragment, type ReactNode } from 'react';
import { type SelectionActionKey, useSelectionActions } from '../app/selection-actions.ts';
import { session } from '../app/session.ts';
import { getDocs } from '../app/store.ts';
import { canComment } from '../comments/store.ts';
import { mayExportDoc } from '../topbar/export.ts';
import { canCopyImages } from '../visuals/picture.ts';
import { deleteCodeBlock, deleteWords } from './code-actions.ts';
import type { CodeBlockView } from './code-view.ts';
import { copyDiagram, downloadDiagram } from './diagram-picture.ts';

const MARKS: ReadonlyArray<{ key: SelectionActionKey; label: string }> = [
  { key: 'comment', label: uiText('Comment') },
  { key: 'react', label: uiText('Add reaction') },
];

export const codeMenuLabel = ({ live }: CodeBlockView): string => (live === 'mermaid' ? uiText('Diagram actions') : live ? uiText('Block actions') : uiText('Code block actions'));

/** Whether a reader of the block has anything in its menu. */
export const hasCodeMenu = (block: CodeBlockView | null): boolean => !!block && (block.view.editable || canComment() || block.diagram !== null);

function tabName(): string | undefined {
  const { project, activeTab } = getDocs();
  return project?.files.find(file => file.id === activeTab)?.name;
}

export function CodeMenuRows({ block, select }: { block: CodeBlockView; select(): void }): ReactNode {
  const actions = useSelectionActions(each => each.actions);
  const mayDownload = useExportAllowed(session().downloads) && mayExportDoc();
  const { view, live, diagram } = block;
  const { editable } = view;
  const groups: ReactNode[][] = [
    MARKS.flatMap(({ key, label }) => {
      const action = canComment() ? actions[key] : undefined;
      if (!action) return [];
      const run = () => {
        select();
        if (action.available()) action.run(block.dom);
      };
      return [<ChromeMenuItem key={key} onSelect={run}>{label}</ChromeMenuItem>];
    }),
    [
      diagram && canCopyImages() && <ChromeMenuItem key="image" onSelect={() => copyDiagram(block.diagram)}>{uiText('Copy as image')}</ChromeMenuItem>,
      diagram && mayDownload && <ChromeMenuItem key="png" onSelect={() => downloadDiagram(block.diagram, tabName())}>{uiText('Download as PNG')}</ChromeMenuItem>,
      block.node.content.size > 0 && <ChromeMenuItem key="copy" onSelect={() => void block.copy()}>{uiText('Copy code')}</ChromeMenuItem>,
      editable && block.sourceShown && <ChromeMenuItem key="language" onSelect={() => block.openLanguages(true)}>{uiText('Set language')}</ChromeMenuItem>,
    ].filter(Boolean),
    editable ? [<ChromeMenuItem key="delete" danger onSelect={() => deleteCodeBlock(view, block.pos, live)}>{deleteWords(live).row}</ChromeMenuItem>] : [],
  ];
  return groups
    .filter(group => group.length > 0)
    .map((group, index) => (
      <Fragment key={index}>
        {index > 0 && <ChromeMenuSeparator />}
        {group}
      </Fragment>
    ));
}
