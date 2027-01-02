/** Dot position of a short decimal marker at the start of a line. */
function marker(line: string): number {
  const dot = line.indexOf('.');
  if (dot < 1 || ![' ', '\u00a0'].includes(line.charAt(dot + 1))) return -1;
  const prefix = line.slice(0, dot);
  return /^[ \u00a0]*[0-9]{1,3}$/.test(prefix) ? dot : -1;
}

/** A run with skipped or repeated numbers is literal text, including its first line. */
export function escapeSkippedNumbers(source: string, displayed = source): string {
  const lines = source.split('\n');
  const labels = displayed.split('\n');
  let run = -1;
  let expected = 0;
  let skipped = false;
  for (let i = 0; i <= labels.length; i++) {
    const label = labels[i]?.replace(/[\ufdd0-\ufdd4]/g, '') ?? '';
    const dot = marker(label);
    if (dot !== -1) {
      const value = Number(label.slice(0, dot));
      if (run === -1) run = i;
      else if (value !== expected) skipped = true;
      expected = value + 1;
      continue;
    }
    if (skipped) {
      for (let n = run; n < i && n < lines.length; n++) {
        const line = lines[n]!;
        const at = marker(line);
        if (at > 0) lines[n] = line.slice(0, at) + '\\' + line.slice(at);
      }
    }
    run = -1;
    skipped = false;
  }
  return lines.join('\n');
}

export function visibleNoteNumbers(source: string): string {
  return source.replace(/^([ \u00a0]*[0-9]{1,3})\\\.([ \u00a0])/gm, '$1.$2');
}
