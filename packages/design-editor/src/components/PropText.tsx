import { useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactElement } from 'react';
import { isComposingKey } from '@openartifactsai/ui/keys';

interface PropTextProps {
  name: string;
  value?: string;
  placeholder?: string;
  disabled?: boolean;
  onChange(value: string | undefined): void;
}

type Field = HTMLInputElement | HTMLTextAreaElement;

/** Scoped by its parent's React key to one selection and one property. */
export function PropText({ name, value, placeholder, disabled, onChange }: PropTextProps): ReactElement {
  const field = useRef<Field | null>(null);
  const transfer = useRef(false);
  const before = useRef(value);
  const [cleared, setCleared] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const text = value ?? (cleared ? '' : placeholder ?? '');
  const showLines = expanded || text.includes('\n');

  useLayoutEffect(() => {
    const node = field.current;
    if (!(node instanceof HTMLTextAreaElement)) return;
    setExpanded(true);
    node.style.height = 'auto';
    node.style.height = `${node.scrollHeight + 2}px`;
    if (transfer.current) {
      node.focus({ preventScroll: true });
      node.setSelectionRange(text.length, text.length);
      transfer.current = false;
    }
  }, [text, showLines]);

  const update = (next: string): void => {
    if (!showLines && next.includes('\n')) transfer.current = field.current === document.activeElement;
    setCleared(!next);
    onChange(next || undefined);
  };
  const keys = (event: KeyboardEvent<Field>): void => {
    if (isComposingKey(event.nativeEvent)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setCleared(false);
      if (before.current !== value) onChange(before.current);
      event.currentTarget.select();
    } else if (event.key === 'Enter' && (!showLines || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      before.current = value;
      event.currentTarget.select();
    }
  };
  const paste = (event: ClipboardEvent<HTMLInputElement>): void => {
    const pasted = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
    if (!pasted.includes('\n')) return;
    event.preventDefault();
    event.stopPropagation();
    const { selectionStart, selectionEnd } = event.currentTarget;
    update(text.slice(0, selectionStart ?? text.length) + pasted + text.slice(selectionEnd ?? text.length));
  };
  const control = {
    ref: (node: Field | null) => { field.current = node; },
    'aria-label': name,
    'data-inspector-words': '',
    className: 'min-h-7 min-w-0 flex-1 max-h-40 resize-none overflow-y-auto rounded-[6px] border border-transparent bg-chrome-hover px-2 py-1 text-[13px] leading-[18px] outline-none focus:border-chrome-focus',
    value: text, placeholder: !text ? placeholder : undefined, disabled,
    onKeyDown: keys,
    onFocus: () => { if (!transfer.current) before.current = value; },
    onBlur: () => { if (!transfer.current) setCleared(false); },
    onChange: (event: { currentTarget: Field }) => update(event.currentTarget.value),
  };
  return showLines ? <textarea {...control} rows={1} /> : <input {...control} type="text" onPaste={paste} />;
}
