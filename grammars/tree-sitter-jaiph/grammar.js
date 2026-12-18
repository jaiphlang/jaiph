/// <reference types="tree-sitter-cli/dsl" />

// Tree-sitter grammar for Jaiph (.jh / *.test.jh).
//
// This is a token-oriented ("lexer-style") grammar: `source_file` is a flat
// repeat of tokens rather than a full syntactic parse of every statement form.
// That is deliberate and matches what editor highlighting needs — Zed drives
// syntax highlighting and language injection from queries against the token
// stream, not from a semantic tree. The single source of truth for Jaiph
// semantics is the TypeScript compiler under `src/`; duplicating its full
// grammar here would be a second, drift-prone parser. Keeping this loose makes
// the grammar robust (it never fails to tokenize a valid file) while still
// giving distinct nodes for every construct the highlight queries care about.
//
// Keyword literals are extracted from `identifier` via the `word` directive, so
// e.g. `stdin` is only a keyword when it stands alone, never inside `stdinput`.
// `run` is NOT a keyword — it is an ordinary identifier, so a call is bare
// (`save(path)`, `async save(path)`) and `stdin x -> save(path)` connects stdin
// to a call. Dotted names (`agent.model`, `helpers.scan`) tokenize as
// `qualified_identifier` so a leading segment like `run` in `run.recover_limit`
// is not mis-highlighted as a keyword.

module.exports = grammar({
  name: "jaiph",
  word: ($) => $.identifier,
  extras: ($) => [/\s/],
  rules: {
    source_file: ($) => repeat($._token),

    _token: ($) =>
      choice(
        $.comment,
        $.triple_string,
        $.string,
        $.fenced_block,
        $.quote_script,
        $.regex,
        $.number,
        $.qualified_identifier,
        // declaration keywords (`type` is contextual in the compiler, but a
        // standalone `type` token is always surfaced so highlighters can paint
        // type declarations)
        "import", "export", "as", "config", "channel", "script",
        "def", "test", "use", "env", "type",
        // command keywords (no `run` — calls are bare)
        "const", "prompt", "log", "logerr", "logwarn",
        "fail", "return", "send", "recover", "catch", "stdin",
        // control keywords
        "if", "else", "for", "in", "match", "async", "returns", "not", "fold",
        // test-block keywords
        "mock", "allow_failure",
        "expect_contain", "expect_not_contain", "expect_equal",
        // constants
        "true", "false",
        // operators / punctuation. `:` introduces a type annotation / record
        // field; `?` is the optional-type suffix (the coalesce `??` is an
        // operator, split off by maximal-munch).
        $.operator,
        "{", "}", "(", ")", "[", "]", ".", ",", ":", "?",
        $.identifier,
      ),

    comment: ($) => token(/#.*/),

    // The send form is `->` only; `<-` is E_PARSE in the language, so it is not
    // an operator token (highlighters must not surface it as a send arrow).
    // `??` is the optional-coalesce; `|` joins string-enum / match alternands;
    // `< <= > >=` are the numeric comparisons; `&&` / `||` combine conditions and
    // `!` negates a parenthesized condition group. Multi-char operators precede
    // their single-char prefixes so maximal-munch keeps `->`/`<=`/`||`/`!=` whole.
    operator: ($) =>
      choice("->", "=>", "==", "!=", "=~", "!~", "<=", ">=", "??", "&&", "||", "<", ">", "|", "!", "="),

    // Integer or decimal, optionally negative (`7`, `0.5`, `-1`). The leading
    // `-` never swallows the `-` of `->`, because a digit must follow.
    number: ($) => token(/-?[0-9]+(\.[0-9]+)?/),

    identifier: ($) => token(/[A-Za-z_][A-Za-z0-9_]*/),

    qualified_identifier: ($) =>
      token(/[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)+/),

    regex: ($) => token(seq("/", /[^/\n]+/, "/")),

    // A `${…}` inside a string may hold its own quoted text (`${xs.join(", ")}`,
    // `${out.lines().join("+")}`), so one interpolation level is lexed as a unit.
    // A `${host.KEY}` (an `env { }` binding's grant read) is its own
    // `grant_interpolation` node so a highlighter can paint it; every other
    // piece of the string is anonymous, so a string stays one `(string)` node.
    string: ($) =>
      seq(
        '"',
        repeat(choice($.grant_interpolation, $._string_piece)),
        token.immediate('"'),
      ),

    grant_interpolation: ($) => token.immediate(prec(2, /\$\{host\.[A-Za-z_][A-Za-z0-9_]*\}/)),

    _string_piece: ($) =>
      token.immediate(
        prec(1, choice(/([^"\\$]|\\.)+/, "$", seq("${", repeat(choice(/[^}"\n]/, /"([^"\\\n]|\\.)*"/)), "}"))),
      ),

    triple_string: ($) =>
      token(seq('"""', repeat(choice(/[^"]/, /"[^"]/, /""[^"]/)), '"""')),

    // One-line script body `'…'`, optionally tagged with an interpreter:
    // `python3'print(1)'`. The tag must touch the opening quote, so the body
    // after a tag is an immediate token. Lower precedence than `fenced_block`
    // so `'''` is not tokenized as an empty quote_script plus a leftover `'`.
    quote_script: ($) =>
      choice(
        $._quote_body,
        seq(field("language", $._script_tag), $._quote_body_immediate),
      ),

    _quote_body: ($) => token(prec(-1, seq("'", /[^'\n]*/, "'"))),

    _quote_body_immediate: ($) =>
      token.immediate(prec(-1, seq("'", /[^'\n]*/, "'"))),

    // Fenced script / inline-script body: lang''' ... ''' . The optional
    // interpreter tag sits before the opening fence and must touch it
    // (`python3'''`, not `python3 '''`), so the opener after a tag is an
    // immediate `'''` token. The tag drives injection (see injections.scm);
    // the body is aliased to `embedded` so a query can hand it to another
    // grammar.
    fenced_block: ($) =>
      prec(1, seq(
        choice(
          "'''",
          seq(field("language", $._script_tag), token.immediate("'''")),
        ),
        optional(field("body", alias($.fence_content, $.embedded))),
        "'''",
      )),

    // Interpreter tag `[A-Za-z_][A-Za-z0-9_.-]*`. A plain tag lexes as an
    // `identifier` (or `qualified_identifier` when it has dots), so it never
    // conflicts lexically with ordinary names; the parser takes the tag reading
    // only when an immediate quote follows. Any other tag (`ts-node`,
    // `python3.11`) needs its own token: `tag_word` only matches text that has
    // a `-` or a `.` followed by a digit, so it never shadows an identifier or
    // a qualified name, and it never ends in `-`, so `x->ch` still lexes as an
    // arrow.
    _script_tag: ($) =>
      choice(
        alias($.identifier, $.language),
        alias($.qualified_identifier, $.language),
        alias($.tag_word, $.language),
      ),

    tag_word: ($) =>
      token(
        /[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*(-[A-Za-z0-9_]|\.[0-9])([A-Za-z0-9_]|[.-][A-Za-z0-9_])*/,
      ),

    fence_content: ($) => token(prec(-1, /([^']|'[^']|''[^'])+/)),
  },
});
