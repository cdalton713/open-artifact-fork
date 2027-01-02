/** Resolve ambiguous punctuation once for a series, before comparing values. */
type Reader = (text: string) => number | undefined;
type Values = ReturnType<Reader>[];

const spaced = /(?<![\d.,\p{L}])\d{1,3}(?:[' \u2019\u2009\u00a0\u202f]\d{3})+(?!\d)/gu;

function sample(text: string): string {
  const currency = text.search(/\p{Sc}(?=\d)/u);
  const tail = currency < 0 ? text : text.substring(currency);
  return tail.match(/\d[0-9,.]*(?:\s?(?:%|(?:million|billion|thousand|bn|[bkm])\b))?/i)?.[0] ?? '';
}

function swap(text: string): string {
  return text.replace(/[,.]/g, mark => mark === ',' ? '.' : ',');
}

function read(text: string, digits: string, parse: Reader): number | undefined {
  if (/^(?:0|\d{4,}),\d/.test(digits) || /\.[0-9]+[,.]\d/.test(digits)) return;
  // Grouping may use pairs before the final three digits.
  for (const comma of digits.matchAll(/(?<=\d),(?=\d)/g)) {
    if (!/^(?:\d{2},)*\d{3}(?!\d)/.test(digits.slice(comma.index + 1))) return;
  }
  return parse(text);
}

function magnitudeRatio(values: Values): number {
  let lowest = Infinity;
  let highest = 0;
  for (const value of values) {
    if (!value) continue;
    lowest = Math.min(lowest, Math.abs(value));
    highest = Math.max(highest, Math.abs(value));
  }
  return highest / lowest;
}

export function readNumberSeries(cells: readonly string[], parse: Reader): Values {
  const readings = cells.map(cell => {
    const text = cell.replace(spaced, match => match.replace(/[^0-9]/g, ''));
    const digits = sample(text);
    return {
      digits,
      money: text.includes('\u20ac') || /\d\s?\p{Sc}(?!\s?[0-9])/u.test(text),
      dot: read(text, digits, parse),
      comma: read(swap(text), swap(digits), parse),
    };
  });
  const comparable = readings.filter(({ dot, comma }) => dot !== undefined || comma !== undefined);
  const matches = (pattern: RegExp) => comparable.some(({ digits }) => pattern.test(digits));
  const dot = readings.map(item => item.dot);
  if (comparable.some(item => item.comma === undefined)) return dot;
  if (matches(/^[1-9][0-9]{0,2},\d{3}(?!\d)/) && !matches(/^0,\d|\.[0-9]+,/)) return dot;
  const comma = readings.map(item => item.comma);
  if (comparable.some(item => item.dot === undefined)) return comma;
  if (!matches(/^\d{3,}(?![.0-9])|\.[0-9]00/) || matches(/\.[0-9]+\s?[a-z%]/i)) return dot;
  return readings.some(item => item.money) || magnitudeRatio(comma) < magnitudeRatio(dot) ? comma : dot;
}
