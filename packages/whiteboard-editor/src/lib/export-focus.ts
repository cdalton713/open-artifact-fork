interface TextControl {
  localName: string;
  type?: string;
  readOnly?: boolean;
  isContentEditable?: boolean;
}

/** Defer the file notice while typing. Date and time pickers can take focus without accepting free text. */
export function editingText(field: TextControl): boolean {
  if (field.isContentEditable) return true;
  if (field.readOnly) return false;
  if (field.localName === 'textarea') return true;
  return field.localName === 'input' && ['email', 'number', 'password', 'search', 'tel', 'text', 'url'].includes(field.type ?? '');
}
