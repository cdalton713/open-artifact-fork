/** Lean 4 for the highlighter: its comments nest, a prime can end a name, and `sorry` stands out as what is missing. */
import type { CallbackResponse, HLJSApi, Language, Mode } from 'highlight.js';

const DECLARING = [
  'theorem lemma def abbrev example instance structure inductive class axiom opaque',
  'namespace section end open export import variable universe mutual deriving extends where attribute set_option',
  'macro macro_rules syntax notation infix infixl infixr prefix postfix elab elab_rules declare_syntax_cat initialize',
  'private protected noncomputable partial unsafe nonrec local scoped termination_by decreasing_by',
];
const TERMS = ['by fun match with at from have show let in do if then else for while unless return', 'calc suffices obtain using forall exists try catch finally throw mut'];
const TACTICS = [
  'simp simp_all simp_arith dsimp rw rewrite rwa erw exact exact_mod_cast intro intros rintro apply refine refine\'',
  'cases cases\' rcases induction induction\' constructor rfl trivial decide omega linarith nlinarith norm_num norm_cast push_cast',
  'ring ring_nf field_simp positivity aesop tauto contradiction exfalso assumption unfold specialize generalize',
  'ext funext congr subst injection use all_goals any_goals repeat case conv',
];
const SORTS = 'Type Sort Prop';
const KEYWORDS = {
  $pattern: String.raw`[A-Za-z_][\w.']*`,
  keyword: [...DECLARING, ...TERMS].join(' '),
  built_in: [...TACTICS, SORTS].join(' '),
  literal: 'true false',
};

/** `'a'` is a character, but not right after a name, where the prime belongs to it. */
function notInName(match: RegExpMatchArray, response: CallbackResponse): void {
  const before = match.index ? match.input?.[match.index - 1] : undefined;
  if (before !== undefined && /[\p{L}\p{N}]|['_!?]/u.test(before)) response.ignoreMatch();
}

export default function lean(hljs: HLJSApi): Language {
  const text: Mode = { scope: 'string', begin: '"', end: '"', contains: [hljs.BACKSLASH_ESCAPE] };
  return {
    name: 'Lean',
    disableAutodetect: true,
    keywords: KEYWORDS,
    contains: [
      hljs.COMMENT(/\/-/, /-\//, { contains: ['self'] }),
      hljs.COMMENT(/--/, /$/),
      text,
      { scope: 'string', match: /'(?:\\(?:u[\da-fA-F]{4}|x[\da-fA-F]{2}|[\\'"ntr])|[^\\'\n])'/, 'on:begin': notInName },
      { scope: 'meta', begin: /@\[/, end: /\]/, contains: [text] },
      { scope: 'meta', match: /#[a-z_]\w*/ },
      { scope: 'deletion', match: /\b(?:admit|sorry)\b/ },
      {
        begin: [/\b(?:abbrev|axiom|class|def|inductive|lemma|opaque|structure|theorem)\b/, /[ \t]+/, /[^\s:,()[\]{}]+/],
        beginScope: { 1: 'keyword', 3: 'title.function' },
      },
      { scope: 'number', match: /\b(?:0[bB][01]+|0[oO][0-7]+|0[xX][\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/ },
    ],
  };
}
