/**
 * The texts an agent gets (the skill, the always-on prompt, the tools' definitions) without the built-in types that are
 * not offered: an app that carries Open Artifacts offers some of them (`host.json`, `types.builtins`), a runtime may be
 * packaged with some of them, and a person may turn one off. The texts are written once, with marks where they speak of
 * a built-in type; {@link offeredText} reads the marks.
 *
 * - `{{#motion}}…{{/}}`: kept when motion is offered. `{{#slides|docs}}…{{/}}`: when one of them is.
 *   `{{#any}}…{{/}}`: when any built-in type is.
 * - `{{^motion}}…{{/}}`: kept when motion is not offered (none of them, with several). Both nest.
 * - `{{, slides:a deck|docs: a doc|*: …}}`: the items whose type is offered, joined with commas; `{{; …}}` with
 *   semicolons, `{{and …}}` and `{{or …}}` with that word before the last one. A key takes several types (`slides+docs`:
 *   one of them) or `*` (always there). An item is its text as written, the space before it included; whichever item
 *   comes first gets the space and the capital of the one written first. Items hold no `|` and no `}}`.
 *
 * Platform neutral: no Node or DOM APIs.
 */

import { BUILTIN_TYPE_IDS } from './type-authoring.ts';

const BLOCK = /\{\{([#^])([a-z|-]+)\}\}((?:(?!\{\{[#^])[\s\S])*?)\{\{\/\}\}/g;
const LIST = /\{\{(,|;|and|or) ((?:(?!\}\})[\s\S])*)\}\}/g;

/** `text` with its marks read. `builtins`: the built-in types offered; left out: all of them. */
export function offeredText(text: string, builtins?: readonly string[] | null): string {
  const has = (id: string): boolean => id === '*' || !builtins || (id === 'any' ? builtins.length > 0 : builtins.includes(id));
  let out = text;
  for (let before = ''; before !== out; ) {
    before = out;
    out = out.replace(BLOCK, (_, sign: string, ids: string, inner: string) => (ids.split('|').some(has) === (sign === '#') ? inner : ''));
  }
  return out.replace(LIST, (_, join: string, body: string) => {
    const items = body.split('|').map((item) => {
      const at = item.indexOf(':');
      return { types: item.slice(0, at).trim().split('+'), text: item.slice(at + 1) };
    });
    const kept = items.filter((item) => item.types.some(has)).map((item) => item.text);
    if (!kept.length) return '';
    const lead = items[0]!.text;
    const space = /^\s*/.exec(lead)![0];
    let first = kept[0]!.trimStart();
    if (/^\p{Lu}/u.test(lead.trimStart())) first = first.charAt(0).toUpperCase() + first.slice(1);
    const rest = kept.slice(1);
    const mark = join === ';' ? ';' : ',';
    return space + first + rest.map((item, i) => (join.length > 1 && i === rest.length - 1 ? ` ${join}${item}` : `${mark}${item}`)).join('');
  });
}

/**
 * The built-in types among these, for {@link offeredText}. Undefined (every text whole) when all of them are there, and
 * when none is: a list that could not be read says nothing about what is offered.
 */
export function offeredBuiltins(types: Iterable<{ id: string }>): string[] | undefined {
  const ids = new Set([...types].map((type) => type.id));
  const offered = BUILTIN_TYPE_IDS.filter((id) => ids.has(id));
  return offered.length && offered.length < BUILTIN_TYPE_IDS.length ? offered : undefined;
}
