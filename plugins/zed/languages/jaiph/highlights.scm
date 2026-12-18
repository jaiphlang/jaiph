; Jaiph syntax highlighting for Zed.
; Capture names follow Zed's highlight scopes so they map onto the active theme.

; Keywords: declarations, commands, control flow, and test-block constructs.
[
  "import" "export" "as" "config" "channel" "script" "def" "test" "use" "env" "type"
  "const" "prompt" "log" "logerr" "logwarn" "fail" "return"
  "send" "recover" "catch" "stdin"
  "if" "else" "for" "in" "match" "async" "returns" "not" "fold"
  "mock" "allow_failure" "expect_contain" "expect_not_contain" "expect_equal"
] @keyword

["true" "false"] @boolean

(comment) @comment

[
  (string)
  (triple_string)
  (quote_script)
] @string

; Fenced script delimiters and their interpreter tag: `python3'''` … `'''`. The
; tag is coloured like the fence it opens, as the one-line `node'…'` tag already
; is (it sits inside the @string `quote_script`). The body is injected.
(fenced_block "'''" @string)
(fenced_block language: (language) @string)

(regex) @string.regex

(number) @number

(operator) @operator

[
  "{" "}"
  "(" ")"
  "[" "]"
] @punctuation.bracket

; Dotted names: config keys (agent.model), qualified refs (helpers.scan).
(qualified_identifier) @property

(identifier) @variable

; Type names. The flat grammar carries no type context, so follow Jaiph's
; lexical convention: a TYPE_NAME is uppercase-first (`Report`, and `lib.Review`
; via the qualified rule below), while `string` / `number` / `boolean` are the
; scalar builtins. Placed after the generic @variable / @property rules so the
; type scope wins for those names (a later match overrides an earlier one). The
; callee rules below still win, so an uppercase call target stays a function.
((identifier) @type
  (#match? @type "^[A-Z]")
  (#not-match? @type "^[A-Z][A-Z0-9_]+$"))

; An ALL_CAPS name of two or more characters is a constant: an env key after
; `use` or in an `env { }` block, or a module `const` such as `LIMIT`. Never a type (excluded above).
((identifier) @constant
  (#match? @constant "^[A-Z][A-Z0-9_]+$"))

((identifier) @type.builtin
  (#match? @type.builtin "^(string|number|boolean)$"))

((qualified_identifier) @type
  (#match? @type "\\.[A-Z][A-Za-z0-9_]*$")
  (#not-match? @type "^host\\."))

; Grant reads in an `env { }` binding: `NAME: host.KEY` and `"…${host.KEY}…"`.
; Placed after the @property qualified-name rule so the grant scope wins for
; `host.KEY` (the @type rule above skips `host.` names). The block's keys are
; ALL_CAPS @constant, like the keys of a flat `use` list.
((qualified_identifier) @variable.special
  (#match? @variable.special "^host\\.[A-Za-z_][A-Za-z0-9_]*$"))
(grant_interpolation) @variable.special

; A call is a name immediately followed by `(` — the callee is a function.
; `run` is not a keyword, so bare calls (`setup_env()`), def calls
; (`check_deps(`), and qualified calls (`helpers.scan(`) all match here; a lone
; `run` (no `(`) stays @variable. Placed after the generic identifier/property
; rules so the function scope wins for a callee.
(source_file (identifier) @function . "(")
(source_file (qualified_identifier) @function . "(")

; Named prompt invocation / definition: the callee after `prompt` is a function.
; The grammar is flat, so `prompt` and its callee are adjacent children.
(source_file
  "prompt" .
  (identifier) @function)

; Match-arm wildcard `_`.
((identifier) @constant.builtin
  (#eq? @constant.builtin "_"))

; Built-in string / array methods: `out.lines()`, `s.split(",")`, `xs.join(", ")`,
; and a chained hop after `)` (`out.lines().join(", ")`). The method is a builtin,
; not a user callee; without `(` a `lines` / `split` / `join` segment stays a
; field (@property). Placed after the callee rules so the builtin scope wins.
(source_file
  (qualified_identifier) @function.builtin . "("
  (#match? @function.builtin "\\.(lines|split|join)$"))
(source_file
  "." . (identifier) @function.builtin . "("
  (#match? @function.builtin "^(lines|split|join)$"))
