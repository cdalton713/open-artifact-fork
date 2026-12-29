import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { mayExportHere } from '@openartifactsai/editor-kit';
import { useExportAllowed } from '@openartifactsai/editor-kit/react';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { exportElement, type ElementFormat } from '../services/export.ts';
import { session } from '../services/session.ts';
import { useView } from '../state/view.ts';
import { PButton, PNote, PRow, PSection, PSelect, PTipButton } from './fields.tsx';

const formats = [{ value: 'png', label: 'PNG' }, { value: 'jpg', label: 'JPEG' }];
const scales = [0.5, 1, 2, 4].map(value => ({ value: String(value), label: value + '\u00d7' }));

/** Keep format and scale when moving from one element to the next. */
export function ElementExport() {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<ElementFormat>('png');
  const [scale, setScale] = useState('2');
  const [working, setWorking] = useState(false);
  const selection = useView(s => s.selection);
  const [error, setError] = useState<{ selection: typeof selection; text: string } | null>(null);
  const allowed = useExportAllowed(session().downloads) && mayExportHere(session().viewer.role, session().downloads);
  const submit = async () => {
    if (working || !allowed) return;
    setWorking(true);
    setError(null);
    try {
      const result = await exportElement(format, Number(scale));
      if (result.state === 'failed') {
        const stale = uiText('Couldn\u2019t export \u2014 try re-selecting');
        setError({ selection, text: result.reason === stale ? stale : uiText('Export failed \u2014 try again') });
      }
    } finally {
      setWorking(false);
    }
  };
  const title = uiText('Export');
  const toggle = open ? uiFormat`Hide ${title}` : uiFormat`Show ${title}`;
  const Icon = open ? Minus : Plus;
  const button = <PTipButton label={toggle} tip={toggle} aria-expanded={open} onClick={() => setOpen(!open)}>
    <Icon className="size-3.5" strokeWidth={1.5} />
  </PTipButton>;
  return (
    <PSection title={title} action={button}>
      {open && <>
        <PRow label={uiText('Format')}>
          <PSelect aria-label={uiText('Format')} value={format} options={formats} onChange={next => setFormat(next === 'jpg' ? 'jpg' : 'png')} />
        </PRow>
        <PRow label={uiText('Scale')}>
          <PSelect aria-label={uiText('Scale')} value={scale} options={scales} onChange={setScale} />
        </PRow>
        <div className="flex items-center justify-end gap-2 px-3 pt-2">
          {error?.selection === selection && <PNote><span role="alert">{error.text}</span></PNote>}
          <PButton primary disabled={working || !allowed} aria-busy={working} onClick={submit}
            title={allowed ? undefined : uiText('Downloads aren\u2019t available to you for this artifact.')}>
            {working ? uiFormat`Exporting ${format === 'png' ? 'PNG' : 'JPEG'}\u2026` : format === 'png' ? uiText('Export PNG') : uiText('Export JPEG')}
          </PButton>
        </div>
      </>}
    </PSection>
  );
}
