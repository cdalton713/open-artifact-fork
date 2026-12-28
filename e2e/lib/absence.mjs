// Whether a page expression only says that things are not there: `!document.querySelector('ins')`, or several such
// joined with `&&`. `page.waitFor` asks every frame, and one frame's yes is enough for a thing that should be there. For
// a thing that should be gone it is not: the Shell's own page never held it, says so at once, and the wait waits for
// nothing. So waitFor takes these as done when no frame still has the thing.

/** The end of the string, template or regular expression that starts at `i`. */
function endOfLiteral(text, i) {
  const close = text[i];
  let inClass = false;
  for (let at = i + 1; at < text.length; at++) {
    const c = text[at];
    if (c === '\\') at += 1;
    else if (close === '`' && c === '$' && text[at + 1] === '{') at = endOfGroup(text, at + 1);
    else if (close === '/' && c === '[') inClass = true;
    else if (close === '/' && c === ']') inClass = false;
    else if (c === close && !inClass) return at;
  }
  return text.length;
}

const startsRegExp = (text, i) => /(^|[(,=:[!&|?{};>]|\breturn)\s*$/.test(text.slice(0, i));

/** The place of the bracket that closes the one at `i`. */
function endOfGroup(text, i) {
  for (let at = i + 1; at < text.length; at++) {
    const c = text[at];
    if ('([{'.includes(c)) at = endOfGroup(text, at);
    else if (')]}'.includes(c)) return at;
    else if ('\'"`'.includes(c) || (c === '/' && startsRegExp(text, at))) at = endOfLiteral(text, at);
  }
  return text.length;
}

/** True when `expression` is one negation, or several joined with `&&`, and nothing else. */
export function saysOnlyAbsent(expression) {
  const text = expression.trim();
  const inBrackets = term => term.startsWith('(') && endOfGroup(term, 0) === term.length - 1;
  if (inBrackets(text)) return saysOnlyAbsent(text.slice(1, -1));
  let from = 0; // where the term being read starts
  const isNegation = term => /^![^!=]/.test(term) || (inBrackets(term) && saysOnlyAbsent(term));
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if ('([{'.includes(c)) i = endOfGroup(text, i);
    else if ('\'"`'.includes(c) || (c === '/' && startsRegExp(text, i))) i = endOfLiteral(text, i);
    else if (c === '&' && text[i + 1] === '&') {
      if (!isNegation(text.slice(from, i).trim())) return false;
      from = i + 2;
      i += 1;
    } else if (c === '?' && text[i + 1] === '.') i += 1;
    // Any other operator beside the negation: it compares or chooses, and one frame's answer is what is asked for.
    else if ('=<>?|&+-*/%,;^'.includes(c) || /^(in|instanceof)\b/.test(text.slice(i)) && /[\s)\]]/.test(text[i - 1] ?? '')) return false;
  }
  return isNegation(text.slice(from).trim());
}
