/**
 * The top bar's Export menu: Word, PDF (Letter or A4), Markdown, HTML or plain text; a doc of several tabs then asks
 * which. On a page with a public address, Copy HTML too, alone where only that is allowed.
 */
import { useExportAllowed, ChromeButton, ChromeMenu, ChromeMenuItem, ChromeSubmenu } from '@openartifactsai/editor-kit/react';
import type { DocExportFormat, DocPaper } from '@openartifactsai/runtime/doc-api';
import { Download } from 'lucide-react';
import { type ReactNode } from 'react';
import { maybeSession } from '../app/session.ts';
import { useDocs } from '../app/store.ts';
import { useMayCopyHtml } from './copy-html.ts';
import { CopyHtmlItem } from './CopyHtml.tsx';
import { exportAsking, exportKey, mayExportDoc } from './export.ts';
import { FORMAT_NAMES, defaultPaper } from './words.ts';
import { useTopBar } from './store.ts';
import { uiText, uiFormat } from '@openartifactsai/ui/language';

const DESCRIBED: Record<DocExportFormat, string> = {
  docx: uiText('The document as a Word document'),
  pdf: uiText('The document as a PDF to read or print'),
  markdown: uiText('The document as a plain-text Markdown file'),
  html: uiText('The document as a web page'),
  text: uiText('The document as a plain .txt file'),
};

const FILE_LABEL: Record<DocExportFormat, string> = { docx: 'Word (.docx)', pdf: 'PDF (.pdf)', markdown: 'Markdown (.md)', html: 'HTML (.html)', text: uiText('Text (.txt)') };

function Item({ format, paper, label, description }: { format: DocExportFormat; paper?: DocPaper; label: string; description?: string }): ReactNode {
  const exporting = useTopBar(state => state.exporting);
  const busy = exporting === exportKey({ format, ...(paper ? { paper } : {}) });
  return (
    <ChromeMenuItem disabled={exporting !== null} description={description} onSelect={() => void exportAsking(format, paper)}>
      {busy ? uiFormat`Exporting to ${FORMAT_NAMES[format]}…` : label}
    </ChromeMenuItem>
  );
}

export function ExportMenu(): ReactNode {
  const ready = useDocs(state => state.phase.kind === 'ready');
  const exports = useExportAllowed(maybeSession()?.downloads) && !!maybeSession() && mayExportDoc();
  const copies = useMayCopyHtml();
  if (!ready || !(exports || copies)) return null;
  const paper = defaultPaper();
  return (
    <ChromeMenu
      align="end"
      tip={{ label: uiText('Export') }}
      trigger={
        <ChromeButton square aria-label={uiText('Export')}>
          <Download className="size-4" strokeWidth={1.5} />
        </ChromeButton>
      }
    >
      {exports ? (
        <>
          <Item format="docx" label={FILE_LABEL.docx} description={DESCRIBED.docx} />
          <ChromeSubmenu label={FILE_LABEL.pdf}>
            <Item format="pdf" paper="letter" label={paper === 'letter' ? uiText('Letter (default)') : 'Letter'} description={uiText('8.5 × 11 in')} />
            <Item format="pdf" paper="a4" label={paper === 'a4' ? uiText('A4 (default)') : 'A4'} description={uiText('210 × 297 mm')} />
          </ChromeSubmenu>
          <Item format="markdown" label={FILE_LABEL.markdown} description={DESCRIBED.markdown} />
          <Item format="html" label={FILE_LABEL.html} description={DESCRIBED.html} />
          <Item format="text" label={FILE_LABEL.text} description={DESCRIBED.text} />
        </>
      ) : null}
      {copies ? <CopyHtmlItem /> : null}
    </ChromeMenu>
  );
}
