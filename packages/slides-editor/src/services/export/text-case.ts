/** Letter case as a stylesheet asks for it, for files that cannot say it. */

/** Apostrophes, and the dots that part syllables. */
const JOINS_WORD = new Set(["'", '\u2019', '\u00b7', '\u2027']);
/** Scripts whose every sign stands for itself: the letter after one starts a word. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const IN_WORD = /[\p{Alphabetic}\p{M}\p{Nd}\p{Pc}]/u;

/** A capital, unless it takes more letters than the small one. */
function capital(letter: string): string {
  const upper = letter.toUpperCase();
  return upper.length === letter.length ? upper : letter;
}

/** Gives the parts of a paragraph their `text-transform`, in order: a word may run on from one part into the next. */
export class LetterCase {
  private midWord = false;

  /** A new line, or something between the words that is no text. */
  breakWord(): void {
    this.midWord = false;
  }

  apply(text: string, transform: string): string {
    let out = '';
    for (const letter of text) {
      const starts = !this.midWord;
      if (!JOINS_WORD.has(letter)) this.midWord = IN_WORD.test(letter) && !UNSPACED.test(letter);
      out += starts && this.midWord && transform === 'capitalize' ? capital(letter) : letter;
    }
    return transform === 'lowercase' ? text.toLowerCase() : out;
  }
}
