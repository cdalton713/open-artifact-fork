import { Button, Dialog } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { type ReactNode } from 'react';
import { dateLocale } from '../i18n/dates.ts';
import { type Publication, visibleSource } from './model.ts';
import { checkReview, useReview } from './review.ts';

const lineCount = (n: number) => (n === 1 ? uiText('1 line') : uiFormat`${n.toLocaleString(dateLocale())} lines`);
const characterCount = (n: number) => (n === 1 ? uiText('1 character') : uiFormat`${n.toLocaleString(dateLocale())} characters`);

export function Source({ item }: { item: Publication }): ReactNode {
  const code = item.code ?? '';
  const shown = visibleSource(code);
  return (
    <section className="flex min-w-0 flex-col gap-2 text-sm">
      <p>{uiFormat`Its code · ${lineCount(code.split('\n').length)} · ${characterCount([...code].length)}`}</p>
      {shown !== code && <p>{uiText('Its code contains characters that can’t be seen, or that change how it reads. Each is shown as a mark like ⟦U+202E⟧.')}</p>}
      {/[\u0590-\u08ff]/u.test(code) && <p>{uiText('Right-to-left letters are shown in source order.')}</p>}
      <p>{uiText('This code can’t be selected or copied here.')}</p>
      <pre className="max-h-[36vh] select-none overflow-auto whitespace-pre-wrap break-all rounded-control bg-surface-2 p-3 text-xs" dir="ltr" style={{ unicodeBidi: 'bidi-override' }} tabIndex={0} onCopy={event => event.preventDefault()}>
        {shown}
      </pre>
      {item.description && <>
        <p>{uiFormat`Its description · ${characterCount([...item.description].length)}`}</p>
        {item.pending && <p>{uiText('Accepting saves this description. It isn’t shown in the Doc, but screen readers, exports, and Agent can read it.')}</p>}
        <p className="break-words">{visibleSource(item.description)}</p>
      </>}
    </section>
  );
}

export function ReviewDialog(): ReactNode {
  const review = useReview(state => state.current);
  if (!review) return null;
  const cancel = () => review.finish(false);
  return (
    <Dialog open title={uiText('Review suggestion')} onOpenChange={open => { if (!open) cancel(); }}
      description={review.ids.length === 1 ? uiText('This adds a widget. Check its code before accepting.') : uiFormat`This adds ${review.ids.length} widgets. Check their code before accepting.`}
      footer={<>
        <Button onClick={cancel}>{uiText('Cancel')}</Button>
        <Button variant="primary" disabled={review.checking} onClick={() => void checkReview(review)}>{uiText('Accept')}</Button>
      </>}>
      <div className="flex flex-col gap-4" data-visual-review="">
        {review.checking && <p role="status">{uiText('Reading its code…')}</p>}
        {review.error && <p role="alert">{review.error}</p>}
        {review.items.map((item, index) => <div key={item.id}>
          {review.items.length > 1 && <h3>{uiFormat`New widget ${index + 1} of ${review.items.length}`}</h3>}
          <Source item={item} />
        </div>)}
      </div>
    </Dialog>
  );
}
