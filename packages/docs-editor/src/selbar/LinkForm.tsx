/** The link box's fields: the text, and the address, where `#` or `/` lists the open tab's headings and the doc's tabs. */
import { announce } from '@openartifactsai/editor-kit';
import { Button, TextInput, isComposingKey } from '@openartifactsai/ui';
import { cn } from '@openartifactsai/ui';
import type { EditorView } from 'prosemirror-view';
import { uiText } from '@openartifactsai/ui/language';
import { type ClipboardEvent, type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { orderedTabs, useDocs } from '../app/store.ts';
import { useEditor } from '../editor/format.ts';
import { focusBoxField } from '../editor/held-keys.ts';
import { linkDrafts } from '../editor/unsaved-drafts.ts';
import { type DocHeading, type DocTab, docHeadings, headingHref, matchTargets, tabHref } from './fragments.ts';
import { closeLink, commitLink, type LinkPop, unlink } from './links.ts';
import { suggestingNow } from '../suggest/mode.ts';
import { checkHref, hrefProblem, pastedHref, stripInvisible } from './link-url.ts';
import { placeExists } from './navigate.ts';

type Target = { kind: 'heading'; heading: DocHeading } | { kind: 'tab'; tab: DocTab };

const LISTING = /^[/#]/;
const LOOKS_LIKE_URL = /^(?:https?:\/\/|mailto:|tel:|www\.|[^\s/]+\.[a-z]{2,}(?:[/:?#]|$))/i;

function useTargets(view: EditorView): { headings: DocHeading[]; tabs: DocTab[] } {
  const files = useDocs(state => state.project?.files);
  const tab = useEditor(state => state.tab);
  const doc = useEditor(state => state.state?.doc ?? view.state.doc);
  return useMemo(
    () => ({
      headings: docHeadings(doc),
      tabs: orderedTabs(files ?? [])
        .filter(file => file.id !== tab)
        .map(file => ({ id: file.id, name: file.name || uiText('Untitled tab') })),
    }),
    [doc, files, tab],
  );
}

/** `shown`: the box is placed and visible; a hidden field can't take the focus, so it is taken once the box shows. */
export function LinkForm({ view, pop, shown }: { view: EditorView; pop: LinkPop; shown: boolean }): ReactNode {
  const listId = useId();
  const textRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(pop.text);
  const [draft] = useState(() => linkDrafts.get(pop.draftKey));
  const [url, setUrl] = useState(draft?.address ?? stripInvisible(pop.href));
  const [invalid, setInvalid] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(draft?.pasted ?? false);
  const [keyed, setKeyed] = useState(-1);
  const [hovered, setHovered] = useState(-1);
  const all = useTargets(view);

  useEffect(() => {
    if (!pop.changed) return;
    setText(pop.text);
    if (pop.textFixed) return;
    textRef.current?.focus();
    textRef.current?.select();
  }, [pop.changed]);

  const typed = url.trim();
  const offersTargets = all.headings.length + all.tabs.length > 0;
  const searchActive = LISTING.test(typed) || (typed.length > 0 && !LOOKS_LIKE_URL.test(typed));
  const listing = offersTargets && !dismissed && searchActive && typed !== stripInvisible(pop.href).trim();
  const matches = useMemo(() => (listing ? matchTargets(typed, all.headings, all.tabs) : { headings: [], tabs: [] }), [listing, typed, all]);
  const targets: Target[] = useMemo(
    () => [...matches.headings.map(heading => ({ kind: 'heading' as const, heading })), ...matches.tabs.map(tab => ({ kind: 'tab' as const, tab }))],
    [matches],
  );
  const queryStem = typed.replace(/^[/#]/, '').toLowerCase();
  const exact = matches.headings.findIndex(heading => heading.slug === queryStem);
  const highlighted = hovered >= 0 && hovered < targets.length ? hovered : keyed >= 0 && keyed < targets.length ? keyed : exact >= 0 ? exact : targets.length ? 0 : -1;

  useEffect(() => {
    if (highlighted >= 0) document.getElementById(`${listId}-${highlighted}`)?.scrollIntoView({ block: 'nearest' });
  }, [highlighted, listId]);

  const pick = (target: Target) => {
    const href = target.kind === 'heading' ? headingHref(target.heading.bid, target.heading.text) : tabHref(target.tab.id);
    const name = target.kind === 'heading' ? target.heading.text : target.tab.name;
    commitLink(href, text.trim() ? text : name);
  };

  const save = () => {
    if (listing && highlighted >= 0) {
      pick(targets[highlighted]!);
      return;
    }
    if (!typed) {
      if (pop.href) unlink();
      else urlRef.current?.focus();
      return;
    }
    const suggesting = suggestingNow();
    const checked = checkHref(typed, suggesting);
    if (!('href' in checked) || (checked.href.startsWith('#') && !placeExists(checked.href, view))) {
      const msg = 'href' in checked ? uiText('Enter a web address like https://example.com') : hrefProblem(checked, suggesting);
      setInvalid(msg);
      urlRef.current?.focus();
      return;
    }
    commitLink(checked.href, text);
  };

  const onUrl = (next: string, pasted = false) => {
    if (next.trim() && next !== stripInvisible(pop.href)) linkDrafts.keep(pop.draftKey, { address: next, pasted });
    else linkDrafts.drop(pop.draftKey);
    setUrl(next);
    setInvalid(null);
    setDismissed(pasted);
    setKeyed(-1);
    setHovered(-1);
  };

  const focusedFor = useRef<string | null>(null);
  useEffect(() => {
    // Once per box (and again when its words change), not each time it scrolls back into sight.
    const key = `${pop.text}\u0000${pop.textFixed ? 1 : 0}`;
    if (!shown || focusedFor.current === key) return undefined;
    const address = !!pop.text || pop.textFixed;
    return focusBoxField(
      'link',
      () => (address ? urlRef : textRef).current,
      field => {
        focusedFor.current = key;
        if (address) field.select();
      },
      held => onUrl(held, true),
    );
  }, [pop.text, pop.textFixed, shown]);

  const onEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || isComposingKey(event.nativeEvent)) return;
    event.preventDefault();
    save();
  };

  const onUrlKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (listing && targets.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const at = highlighted;
      setKeyed(event.key === 'ArrowDown' ? (at + 1) % targets.length : at <= 0 ? targets.length - 1 : at - 1);
      setHovered(-1);
      return;
    }
    if (event.key === 'Escape' && listing) {
      event.preventDefault();
      setDismissed(true);
      return;
    }
    onEnter(event);
  };

  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const href = pastedHref(event.clipboardData);
    if (!href) return;
    event.preventDefault();
    onUrl(href, true);
  };

  const placeholder = offersTargets
    ? all.tabs.length
      ? uiText('Paste a link, or search headings and tabs')
      : uiText('Paste a link, or search headings')
    : uiText('Paste a link');
  const headingsLabel = all.tabs.length ? uiText('Headings in this tab') : uiText('Headings');
  const canSave = typed !== '' || pop.href !== '';

  return (
    <div className="flex flex-col gap-3 text-[13px]">
      <label className="flex flex-col gap-1">
        <span className="font-medium text-chrome-muted">{uiText('Text')}</span>
        <TextInput
          ref={textRef}
          aria-label={uiText('Link text')}
          value={pop.textFixed ? pop.text : text}
          readOnly={pop.textFixed}
          maxLength={400}
          autoComplete="off"
          onChange={event => setText(event.target.value)}
          onKeyDown={onEnter}
        />
        {pop.textFixed ? <span className="text-[12px] text-chrome-muted">{uiText("Text that spans several paragraphs or holds chips can't be edited here.")}</span> : null}
        {pop.changed ? (
          <span role="alert" className="text-[12px] text-danger" data-testid="link-text-changed">
            {pop.text || pop.textFixed
              ? uiText('Someone else changed this text while you were editing. It now shows what the doc says: make your change again, then save.')
              : uiText('The linked text was removed while you were editing. Type the text again, then save.')}
          </span>
        ) : null}
      </label>
      <div className="relative flex flex-col gap-1">
        <label htmlFor={`${listId}-url`} className="font-medium text-chrome-muted">
          {uiText('Link')}
        </label>
        <TextInput
          ref={urlRef}
          id={`${listId}-url`}
          aria-label={uiText('Link URL')}
          value={url}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          role={offersTargets ? 'combobox' : undefined}
          aria-autocomplete={offersTargets ? 'list' : undefined}
          aria-expanded={offersTargets ? listing : undefined}
          aria-controls={listing ? `${listId}-list` : undefined}
          aria-activedescendant={listing && highlighted >= 0 ? `${listId}-${highlighted}` : undefined}
          aria-invalid={invalid ? true : undefined}
          className="placeholder-shown:text-ellipsis"
          onChange={event => onUrl(event.target.value)}
          onKeyDown={onUrlKey}
          onPaste={onPaste}
        />
        {invalid ? (
          <span role="alert" className="text-[12px] text-danger" data-testid="link-url-problem">
            {invalid}
          </span>
        ) : null}
        {listing && targets.length === 0 ? (
          <span role="status" className="text-[12px] text-chrome-muted">
            {uiText('No matches. Try a full web address.')}
          </span>
        ) : null}
        {listing && targets.length > 0 ? (
          <div className="absolute inset-x-0 top-full z-10 mt-1 rounded-[12px] bg-chrome p-1 shadow-chrome-popup">
            <div id={`${listId}-list`} role="listbox" aria-label={all.tabs.length ? uiText('Headings and tabs') : uiText('Headings')} className="max-h-44 overflow-y-auto" onMouseLeave={() => setHovered(-1)}>
              {matches.headings.length ? (
                <TargetGroup label={headingsLabel}>
                  {matches.headings.map((heading, index) => (
                    <TargetRow key={`${heading.bid}`} id={`${listId}-${index}`} on={index === highlighted} onHover={() => setHovered(index)} onPick={() => pick({ kind: 'heading', heading })}>
                      <span className="truncate" style={{ marginLeft: (heading.level - 1) * 12 }}>
                        {heading.text}
                      </span>
                    </TargetRow>
                  ))}
                </TargetGroup>
              ) : null}
              {matches.tabs.length ? (
                <TargetGroup label={uiText('Tabs')}>
                  {matches.tabs.map((tab, offset) => {
                    const index = matches.headings.length + offset;
                    return (
                      <TargetRow key={tab.id} id={`${listId}-${index}`} on={index === highlighted} onHover={() => setHovered(index)} onPick={() => pick({ kind: 'tab', tab })}>
                        <span className="truncate">{tab.name}</span>
                      </TargetRow>
                    );
                  })}
                </TargetGroup>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
      <div className="flex justify-end gap-2">
        <Button
          onClick={() => {
            announce(uiText('Address field closed. The address was not saved'));
            closeLink({ refocus: true });
          }}
        >
          {uiText('Cancel')}
        </Button>
        <Button variant="primary" disabled={!canSave} onClick={save}>
          {uiText('Save')}
        </Button>
      </div>
    </div>
  );
}

function TargetGroup({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <div role="group" aria-label={label}>
      <div aria-hidden="true" className="px-2.5 py-1 text-[12px] font-medium text-chrome-muted">
        {label}
      </div>
      {children}
    </div>
  );
}

function TargetRow({ id, on, onHover, onPick, children }: { id: string; on: boolean; onHover(): void; onPick(): void; children: ReactNode }): ReactNode {
  return (
    <button
      type="button"
      id={id}
      tabIndex={-1}
      role="option"
      aria-selected={on}
      onMouseEnter={onHover}
      onMouseDown={event => event.preventDefault()}
      onClick={onPick}
      className={cn('flex h-7 w-full cursor-pointer items-center rounded-[8px] px-2.5 text-left text-[13px] text-chrome-fg outline-none', on && 'bg-chrome-hover')}
    >
      {children}
    </button>
  );
}
