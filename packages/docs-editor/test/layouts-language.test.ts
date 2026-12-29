// The layouts read in a language of the reader's: the words are taken as the module loads, so the language is set first.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';
import { setUiLanguage } from '@openartifactsai/ui/language';
import { EditorState } from 'prosemirror-state';

const messages = JSON.parse(readFileSync(join(import.meta.dirname, '../public/locales/pt-BR.json'), 'utf8')) as Record<string, string>;
setUiLanguage({ lang: 'pt-BR', messages });
const { schema } = await import('../src/editor/schema.ts');
const { applyLayout, layoutById, layoutHintDecorations } = await import('../src/layouts/layouts.ts');
const { DROPDOWN_TEMPLATES } = await import('../src/insert/dropdown-model.ts');
const { COLUMN_WIDTHS } = await import('../src/tables/table-ops.ts');

const { nodes } = schema;
const p = (text?: string, heading?: number) => nodes.paragraph!.create(heading ? { heading } : null, text ? schema.text(text) : null);
const hintsOf = (doc: Parameters<typeof layoutHintDecorations>[0]) =>
  layoutHintDecorations(doc).map(deco => (deco as unknown as { type: { attrs: Record<string, string> } }).type.attrs['data-layout-hint']);

it('lays a report out in Portuguese, its Background section named as a section', () => {
  const state = EditorState.create({ schema, doc: nodes.doc!.create(null, [p(), p()]) });
  const { doc } = applyLayout(state, layoutById('report')!)!;
  const headings: string[] = [];
  doc.forEach(node => {
    if (node.attrs.heading === 2) headings.push(node.textContent);
  });
  assert.deepEqual(headings, ['Resumo', 'Contexto', 'Constatações', 'Recomendações']);
  assert.equal(hintsOf(doc).length, 4);
});

it('shows the hints under headings an English reader laid out, those filed by sense too', () => {
  const list = nodes.list!.create({ kind: 'bullet' }, [nodes.listItem!.create(null, p())]);
  const doc = nodes.doc!.create(null, [p('Launch', 1), p('Background', 2), p(), p('Done', 2), list]);
  assert.deepEqual(hintsOf(doc), [messages['What prompted this and what you looked at'], messages['What’s finished since the last update']]);
});

it('gives the Priority dropdown and the column widths words that agree', () => {
  assert.deepEqual(DROPDOWN_TEMPLATES.find(template => template.english === 'Priority')!.options.map(option => option.name), ['Baixa', 'Média', 'Alta']);
  assert.deepEqual(COLUMN_WIDTHS.map(width => width.label), ['Estreita', 'Média', 'Larga', 'Extralarga']);
});
