import { test } from "node:test";
import assert from "node:assert/strict";
import { tokenizeFixture, tokenizeSource, hasScope, scopeCount } from "./tmgrammar";

// Each assertion pins a construct that exists in the CURRENT .jh grammar
// (docs/grammar.md + parser sources), so the test breaks if the shipped
// TextMate grammar drifts away from the language.

test("current .jh constructs highlight with the expected scopes", async () => {
  const t = await tokenizeFixture("current.jh");
  const expect: Array<[string, string]> = [
    // Definitions and modifiers
    ["def", "storage.type.def.jaiph"],
    ["export", "storage.modifier.jaiph"],
    ["script", "storage.type.script.jaiph"],
    ["channel", "storage.type.channel.jaiph"],
    ["use", "keyword.control.use.jaiph"],
    ["GITHUB_TOKEN", "variable.other.constant.env.jaiph"],
    ["NPM_TOKEN", "variable.other.constant.env.jaiph"],
    ["analyze", "entity.name.function.prompt.jaiph"],
    ["describe", "entity.name.function.prompt.jaiph"],
    ["helper", "entity.name.function.def.jaiph"],
    ["prompt", "storage.type.prompt.jaiph"],
    ["gh", "entity.name.namespace.jaiph"],
    // Command keywords (including ones the old extension never knew)
    ["prompt", "keyword.control.command.jaiph"],
    ["logwarn", "keyword.control.command.jaiph"],
    ["catch", "keyword.control.command.jaiph"],
    ["recover", "keyword.control.command.jaiph"],
    ["stdin", "keyword.control.command.jaiph"],
    ["fail", "keyword.control.command.jaiph"],
    ["return", "keyword.control.command.jaiph"],
    ["async", "keyword.control.async.jaiph"],
    // if-subject dotted field access: `if answer.risk == "ok"` scopes the base
    // and member with the same field scopes used for `${var.field}`.
    ["answer", "variable.other.jaiph"],
    ["risk", "variable.other.member.jaiph"],
    // Control flow
    ["if", "keyword.control.conditional.jaiph"],
    ["for", "keyword.control.loop.jaiph"],
    ["in", "keyword.control.loop.jaiph"],
    ["fold", "keyword.control.loop.jaiph"],
    ["match", "keyword.control.match.jaiph"],
    ["=>", "keyword.operator.arrow.jaiph"],
    ["_", "constant.language.wildcard.jaiph"],
    // Channels
    ["send", "keyword.control.command.jaiph"],
    ["->", "keyword.operator.send.jaiph"],
    ["->", "keyword.operator.route.jaiph"],
    ["handler", "entity.name.function.def.jaiph"],
    // Current config keys
    ["agent.model", "variable.other.property.jaiph"],
    ["run.recover_limit", "variable.other.property.jaiph"],
    ["module.name", "variable.other.property.jaiph"],
    // Prompt returns schema
    ["returns", "keyword.control.returns.jaiph"],
  ];
  for (const [text, scope] of expect) {
    assert.ok(hasScope(t, text, scope), `expected "${text}" to have scope ${scope}`);
  }

  // `if answer.risk == "ok"`: the dotted subject must scope `answer` as a
  // variable, NOT a module namespace. If the if-subject field pattern regresses,
  // `answer.risk` falls through to the qualified-reference rule and `answer`
  // becomes entity.name.namespace, so this guards the new field-access path.
  assert.ok(
    !hasScope(t, "answer", "entity.name.namespace.jaiph"),
    "`if answer.risk` must scope answer as a variable, not a module namespace",
  );

  // Named prompt invocation `const insight = prompt analyze(log)` scopes the
  // callee as a prompt function — separate from the `export prompt analyze(...)`
  // definition. Both occurrences carry the scope, so require at least two.
  assert.ok(
    scopeCount(t, "analyze", "entity.name.function.prompt.jaiph") >= 2,
    "`analyze` must scope as a prompt function at both its definition and its call site",
  );

  // A call is a name immediately followed by `(`: the callee scopes as a
  // function. This holds for a bare call (`setup_env()`), a def call
  // (`check_deps(...)`), and a qualified call (`helpers.scan(...)`, where the
  // last segment is the function). `run` is not a keyword, so none of these
  // needs a leading command word.
  assert.ok(
    hasScope(t, "setup_env", "entity.name.function.jaiph"),
    "bare call `setup_env()` must scope its callee as a function",
  );
  assert.ok(
    hasScope(t, "check_deps", "entity.name.function.jaiph"),
    "def call `check_deps(...)` must scope its callee as a function",
  );
  assert.ok(
    hasScope(t, "scan", "entity.name.function.jaiph"),
    "qualified call `helpers.scan(...)` must scope its last segment as a function",
  );

  // Bare inline-script call `'echo hello'()`: the one-line body scopes as an
  // unquoted script, proving the inline call no longer needs a `run` prefix.
  assert.ok(
    hasScope(t, "'echo hello'", "string.unquoted.script.jaiph"),
    "bare inline-script call must scope its one-line body as a script",
  );

  // `stdin status -> shout(task)` connect: `stdin` is a command keyword, the
  // connect arrow `->` shares the send operator class, and the target callee
  // scopes as a function.
  assert.ok(hasScope(t, "stdin", "keyword.control.command.jaiph"), "`stdin` must scope as a command keyword");
  assert.ok(hasScope(t, "->", "keyword.operator.send.jaiph"), "connect arrow `->` must share the send operator class");
  assert.ok(hasScope(t, "shout", "entity.name.function.jaiph"), "stdin-connect target must scope its callee as a function");
});

test("0.17 surface: types, optionals, comprehensions, indexing, and numeric comparisons", async () => {
  const t = await tokenizeFixture("current.jh");
  const expect: Array<[string, string]> = [
    // `type` keyword and type names (user types + scalar builtins both scope as
    // types; the declaration, annotation, and `returns` positions all carry it).
    ["type", "storage.type.type.jaiph"],
    ["Report", "entity.name.type.jaiph"],
    ["Change", "entity.name.type.jaiph"],
    ["Meta", "entity.name.type.jaiph"],
    ["string", "entity.name.type.jaiph"],
    ["number", "entity.name.type.jaiph"],
    // Operators: coalesce, the enum / type-union pipe, and the optional suffix.
    ["??", "keyword.operator.coalesce.jaiph"],
    ["|", "keyword.operator.type.jaiph"],
    ["?", "keyword.operator.optional.jaiph"],
    // Numeric comparisons on the right of `if` / `else if`.
    ["<", "keyword.operator.comparison.jaiph"],
    ["<=", "keyword.operator.comparison.jaiph"],
    [">", "keyword.operator.comparison.jaiph"],
    [">=", "keyword.operator.comparison.jaiph"],
    // Condition combinators: `&&` / `||`, and `!` before a parenthesized group.
    ["&&", "keyword.operator.logical.jaiph"],
    ["||", "keyword.operator.logical.jaiph"],
    ["!", "keyword.operator.logical.jaiph"],
  ];
  for (const [text, scope] of expect) {
    assert.ok(hasScope(t, text, scope), `expected "${text}" to have scope ${scope}`);
  }

  // `returns Report` (an unquoted named type) scopes `returns` as the returns
  // keyword and `Report` as a type — distinct from the quoted-schema form.
  assert.ok(hasScope(t, "returns", "keyword.control.returns.jaiph"), "`returns` keyword must scope");
  assert.ok(
    scopeCount(t, "Report", "entity.name.type.jaiph") >= 3,
    "`Report` must scope as a type at its declaration, a parameter annotation, and `returns Report`",
  );

  // A record-literal field value is NOT a type: `{ title: "report", label: build_label() }`
  // keeps its value scopes, and the lowercase callee never becomes a type.
  assert.ok(
    !hasScope(t, "build_label", "entity.name.type.jaiph"),
    "a record-literal field value must not scope as a type",
  );
});

test("a multi-hop stdin pipeline scopes every arrow and every stage callee", async () => {
  // `stdin gen() -> upper() -> count()` is a two-hop pipeline: BOTH `->` must
  // share the send operator class and EVERY stage callee must scope as a
  // function, as a plain statement and as a `const … =` binding. Fails if only
  // the first arrow/callee is scoped (the pre-begin/end one-hop-only behaviour).
  for (const line of [
    "stdin gen() -> upper() -> count()",
    "const n = stdin gen() -> upper() -> count()",
  ]) {
    const t = await tokenizeSource(`${line}\n`);
    assert.equal(
      scopeCount(t, "->", "keyword.operator.send.jaiph"),
      2,
      `both connect arrows on \`${line}\` must share the send operator class`,
    );
    for (const callee of ["gen", "upper", "count"]) {
      assert.ok(
        hasScope(t, callee, "entity.name.function.jaiph"),
        `stage callee \`${callee}\` on \`${line}\` must scope as a function`,
      );
    }
    assert.ok(
      hasScope(t, "stdin", "keyword.control.command.jaiph"),
      "`stdin` must stay a command keyword on a pipeline line",
    );
  }
});

test("current *.test.jh test-block keywords highlight", async () => {
  const t = await tokenizeFixture("current.test.jh");
  const expect: Array<[string, string]> = [
    ["test", "storage.type.test.jaiph"],
    ["mock", "keyword.control.test.jaiph"],
    ["allow_failure", "keyword.control.test.jaiph"],
    ["expect_contain", "keyword.other.assertion.jaiph"],
    ["expect_not_contain", "keyword.other.assertion.jaiph"],
    ["expect_equal", "keyword.other.assertion.jaiph"],
  ];
  for (const [text, scope] of expect) {
    assert.ok(hasScope(t, text, scope), `expected "${text}" to have scope ${scope}`);
  }
});

test("stale surface from the old extension is not highlighted", async () => {
  // Regression: keys/keywords the old extension assumed no longer exist. If the
  // grammar re-adds any of them, these fail.
  const t = await tokenizeFixture("regression.jh");
  for (const stale of ["wait", "local", "rule", "workflow", "ensure", "inbox", "run"]) {
    assert.ok(
      !hasScope(t, stale, "keyword.control.command.jaiph"),
      `\`${stale}\` must not be scoped as a command keyword`,
    );
    assert.ok(
      !hasScope(t, stale, "storage.type.def.jaiph"),
      `\`${stale}\` must not be scoped as a def keyword`,
    );
    assert.ok(
      !hasScope(t, stale, "storage.modifier.jaiph"),
      `\`${stale}\` must not be scoped as a modifier`,
    );
  }
  assert.ok(
    !hasScope(t, "inbox", "keyword.control.inbox.jaiph"),
    "`inbox` is a channel name, not a send keyword",
  );
  assert.ok(
    hasScope(t, "inbox", "variable.other.channel.jaiph"),
    "`send … -> inbox` should highlight inbox as a channel",
  );
  // `<-` is not the send arrow (`->` only); it must never scope as a send or
  // route operator. The unmatched text may merge with neighbours, so scan every
  // token that contains it rather than requiring an exact `<-` token.
  const arrowTokens = t.filter((tok) => tok.text.includes("<-") && !tok.scopes.includes("comment.line.number-sign.jaiph"));
  assert.ok(arrowTokens.length > 0, "regression fixture must contain a `<-` occurrence in code");
  for (const tok of arrowTokens) {
    assert.ok(
      !tok.scopes.includes("keyword.operator.send.jaiph"),
      "`<-` must not scope as a send operator",
    );
    assert.ok(
      !tok.scopes.includes("keyword.operator.route.jaiph"),
      "`<-` must not scope as a route operator",
    );
  }
  // Stale config keys must not be scoped as config properties.
  for (const stale of [
    "agent.default_model",
    "runtime.docker_enabled",
    "runtime.docker_image",
    "runtime.docker_timeout_seconds",
    "trusted_envs",
  ]) {
    assert.ok(
      !hasScope(t, stale, "variable.other.property.jaiph"),
      `stale config key ${stale} must not be scoped as a config property`,
    );
  }
});

test("interpreter tags before the opening quote scope like the quote they open", async () => {
  // The interpreter tag sits immediately before the opening quote: fenced
  // `python3'''` … `'''`, inline `node'''` … `'''(args)`, and the one-line
  // `python3'…'` forms. The tag carries the scope of the delimiter it prefixes
  // (fence punctuation, or the one-line script string) so it is coloured the
  // same, plus `meta.interpreter-tag.jaiph`; the body enters the matching
  // embedded language.
  const fixture = await tokenizeFixture("current.jh");
  assert.ok(
    hasScope(fixture, "bash", "meta.interpreter-tag.jaiph") && hasScope(fixture, "bash", "punctuation.definition.fence.begin.jaiph"),
    "`script setup_env = bash'''` must scope `bash` as a language tag",
  );
  assert.ok(
    fixture.some(
      (t) => t.text.trim() === "mkdir -p out" && t.scopes.includes("meta.embedded.block.shell.jaiph"),
    ),
    "bash fenced body must be an embedded shell block",
  );

  const t = await tokenizeSource(
    [
      "script py = python3'''",
      "print(1)",
      "'''",
      "script sh = '''",
      "echo plain",
      "'''",
      "script one = python3'print(2)'",
      "def main() {",
      "  const y = node'''",
      "console.log(3)",
      "'''(\"a\")",
      "  ruby'''",
      "puts 4",
      "'''()",
      "  '''",
      "echo untagged",
      "'''()",
      "  const z = python3'print(5)'(\"b\")",
      "  log lua'print(6)'()",
      "  'echo hello'()",
      "}",
      "",
    ].join("\n"),
  );
  const bodyIn = (text: string, scope: string) =>
    t.some((tok) => tok.text.trim() === text && tok.scopes.includes(scope));

  for (const tag of ["python3", "node", "ruby", "lua"]) {
    assert.ok(hasScope(t, tag, "meta.interpreter-tag.jaiph"), `\`${tag}\` must scope as an interpreter tag`);
  }
  assert.ok(
    scopeCount(t, "python3", "meta.interpreter-tag.jaiph") >= 3,
    "fenced, one-line declaration, and one-line inline python3 tags must all scope as tags",
  );
  assert.ok(hasScope(t, "python3", "punctuation.definition.fence.begin.jaiph"), "a fenced tag scopes like its fence");
  assert.ok(hasScope(t, "python3", "string.unquoted.script.jaiph"), "a one-line tag scopes like its quoted body");
  assert.ok(t.every((tok) => !tok.scopes.some((sc) => sc.startsWith("entity.name.tag.language"))), "no separate tag colour");
  // Each fenced opener scopes the bare `'''` as the opening fence.
  assert.ok(
    scopeCount(t, "'''", "punctuation.definition.fence.begin.jaiph") >= 4,
    "every opening `'''` must scope as fence-begin punctuation",
  );
  assert.ok(bodyIn("print(1)", "meta.embedded.block.python.jaiph"), "python3''' body must embed python");
  assert.ok(bodyIn("echo plain", "meta.embedded.block.shell.jaiph"), "untagged fence must default to shell");
  assert.ok(bodyIn("console.log(3)", "meta.embedded.block.javascript.jaiph"), "inline node''' body must embed javascript");
  assert.ok(bodyIn("puts 4", "meta.embedded.block.ruby.jaiph"), "inline ruby''' body must embed ruby");
  // A bare `'''` on its own line opens an untagged inline fence (not a close).
  assert.ok(bodyIn("echo untagged", "meta.embedded.block.shell.jaiph"), "untagged inline fence must open and default to shell");
  // A script block's closing `'''` must close it, not open a new inline fence
  // that swallows the following declarations.
  assert.ok(
    hasScope(t, "one", "entity.name.function.script.jaiph"),
    "declarations after a closed script fence must still highlight",
  );
  // One-line bodies keep the one-line script scope, with or without a tag.
  for (const body of ["'print(2)'", "'print(5)'", "'print(6)'", "'echo hello'"]) {
    assert.ok(hasScope(t, body, "string.unquoted.script.jaiph"), `${body} must scope as a one-line script body`);
  }
  assert.ok(hasScope(t, '"b"', "variable.parameter.jaiph"), "one-line tagged inline call args must scope as parameters");
});

test("a trailing `#` comment after a statement scopes as a line comment", async () => {
  const t = await tokenizeSource(['export def main() {', '  log "x"  # trailing comment', "}"].join("\n"));
  // The `#` and the text after it are one comment token; the statement before it
  // (the string) keeps its own scope.
  assert.ok(
    hasScope(t, "# trailing comment", "comment.line.number-sign.jaiph"),
    "a trailing `#` comment must scope as a line comment",
  );
  assert.ok(hasScope(t, "x", "string.quoted.double.jaiph"), "the statement before the comment keeps its scope");
  // A `#` inside a string is not a comment — the comment scope never appears.
  const s = await tokenizeSource(['export def main() {', '  log "a # b"', "}"].join("\n"));
  assert.ok(
    !s.some((tok) => tok.scopes.includes("comment.line.number-sign.jaiph")),
    "`#` inside a string is not a comment",
  );
});

test("`true` / `false` on the right of `if` / `else if` and as match arms scope as booleans", async () => {
  const t = await tokenizeSource(
    [
      "export def main(r) {",
      "  if r.ok == true {",
      '    log "a"',
      "  } else if r.ok != false {",
      '    log "b"',
      "  }",
      '  const m = match r.ok { true => "T", false => "F", _ => "?" }',
      "}",
    ].join("\n"),
  );
  // The operand carries the conditional meta scope only when the whole `if` /
  // `else if` pattern matched the boolean operand.
  assert.ok(hasScope(t, "true", "meta.conditional.if.jaiph"), "`if r.ok == true` must match the if pattern");
  assert.ok(hasScope(t, "false", "meta.conditional.elseif.jaiph"), "`else if r.ok != false` must match the else-if pattern");
  assert.ok(scopeCount(t, "true", "constant.language.boolean.jaiph") >= 2, "`true` operand and arm must scope as booleans");
  assert.ok(scopeCount(t, "false", "constant.language.boolean.jaiph") >= 2, "`false` operand and arm must scope as booleans");
});

test("a regex operand inside a combined condition stays one regexp token", async () => {
  // `( … )` / `&&` keep the line off the single-comparison `if` rule, so the
  // operand must still scope as a regex and its `||` / `(` / `)` must not
  // become logical operators.
  const t = await tokenizeSource('if x == "a" || (y =~ /a||b/) && z !~ /(c)\\/d/ {\n');
  assert.ok(hasScope(t, "/a||b/", "string.regexp.jaiph"), "a parenthesized regex operand scopes as a regex");
  assert.ok(hasScope(t, "/(c)\\/d/", "string.regexp.jaiph"), "an escaped-slash regex after && scopes as a regex");
  assert.equal(scopeCount(t, "||", "keyword.operator.logical.jaiph"), 1, "only the combinator `||` is a logical operator");
  assert.equal(scopeCount(t, "=~", "keyword.operator.comparison.jaiph"), 1);
});

test("string / array methods .lines() / .split() / .join() scope as builtins, also inside ${…}", async () => {
  const t = await tokenizeSource(
    [
      "export def main(out) {",
      "  for l in out.lines() {",
      '    log "${l}"',
      "  }",
      '  const parts = out.split(",")',
      '  const first = out.lines()[0] ?? ""',
      '  log "${out.lines().join("; ")} ${parts.length} done"',
      "  log r.lines",
      "}",
    ].join("\n"),
  );
  assert.ok(scopeCount(t, "lines", "support.function.builtin.jaiph") >= 3, "every `.lines(` must scope as a builtin");
  assert.ok(hasScope(t, "split", "support.function.builtin.jaiph"), "`.split(` must scope as a builtin");
  assert.ok(hasScope(t, "join", "support.function.builtin.jaiph"), "a chained `.join(` inside ${…} must scope as a builtin");
  // The separator inside the interpolation must not end the outer string.
  assert.ok(hasScope(t, '"; "', "string.quoted.double.jaiph"), "the separator stays a string inside ${…}");
  assert.ok(hasScope(t, "done", "string.quoted.double.jaiph"), "text after the interpolation stays in the string");
  assert.ok(!hasScope(t, "lines", "entity.name.function.jaiph"), "`lines` must not scope as a user callee");
});

test("an unquoted `returns { … }` after a closing `\"\"\"` scopes its type like a one-line returns", async () => {
  // Both triple-quoted prompt forms (a `const … = prompt """` step and a named
  // `prompt p() = """` declaration) end at the closing `"""`; the `returns`
  // type after it must get the same scopes as on a one-line prompt, not be
  // swallowed as plain text by the block's end match.
  const t = await tokenizeSource(
    [
      "type Item = { a: string }",
      'prompt ask(x) = """',
      "  hi ${x}",
      '""" returns { verdict: "ok" | "no", item: Item? }',
      "export def main() {",
      '  const r = prompt """',
      "    hello",
      '  """ returns { status: "approve" | "reject", n: number }',
      '  log "${r.status}"',
      "}",
    ].join("\n"),
  );
  assert.equal(scopeCount(t, "returns", "keyword.control.returns.jaiph"), 2, "both `returns` keywords must scope");
  for (const lit of ["ok", "no", "approve", "reject"]) {
    assert.ok(hasScope(t, lit, "string.quoted.double.jaiph"), `enum literal "${lit}" after """ must scope as a string`);
  }
  assert.ok(scopeCount(t, "|", "keyword.operator.type.jaiph") >= 2, "the enum `|` after \"\"\" must scope as a type operator");
  assert.ok(scopeCount(t, "Item", "entity.name.type.jaiph") >= 2, "`Item` after \"\"\" must scope as a type");
  assert.ok(hasScope(t, "number", "entity.name.type.jaiph"), "`number` after \"\"\" must scope as a type");
  assert.ok(hasScope(t, "?", "keyword.operator.optional.jaiph"), "the optional `?` after \"\"\" must scope");
});

test("types and constants: scalar builtins, named types in params, ALL_CAPS constants, top-level const names", async () => {
  const t = await tokenizeSource(
    [
      'import "./lib.jh" as lib',
      "const LIMIT = 3",
      "type Reading = { pct: number, at: string?, src: lib.Source }",
      "script read use API_TOKEN FACTORY_CMD = python3\'\'\'",
      "print(1)",
      "\'\'\'",
      "returns Reading",
      "def f(r: Reading, xs: [number], n: number = LIMIT): lib.Usage {",
      "  const x: Reading = read()",
      '  log "${LIMIT} ${x.pct}"',
      "  return { pct: LIMIT }",
      "}",
      "",
    ].join("\n"),
  );
  for (const name of ["Reading", "lib.Source", "lib.Usage"]) {
    assert.ok(hasScope(t, name, "entity.name.type.jaiph"), `\`${name}\` must scope as a type`);
  }
  assert.ok(scopeCount(t, "Reading", "entity.name.type.jaiph") >= 4, "Reading in type decl, returns, param, and const annotation");
  assert.ok(scopeCount(t, "number", "support.type.primitive.jaiph") >= 3, "scalar builtins in records and params");
  assert.ok(hasScope(t, "string", "support.type.primitive.jaiph"));
  assert.ok(hasScope(t, "r", "variable.parameter.jaiph") && hasScope(t, "xs", "variable.parameter.jaiph"), "param names stay parameters");
  assert.ok(hasScope(t, "API_TOKEN FACTORY_CMD", "variable.other.constant.env.jaiph"), "use keys are env constants");
  // LIMIT: top-level const name, param default, interpolation, and record-literal value.
  assert.ok(scopeCount(t, "LIMIT", "variable.other.constant.jaiph") >= 4, "every LIMIT is a constant");
  assert.ok(!hasScope(t, "LIMIT", "entity.name.type.jaiph"), "an ALL_CAPS value is never a type");
  assert.ok(hasScope(t, "x", "variable.other.jaiph") && !hasScope(t, "x", "variable.other.constant.jaiph"), "a def-local const stays a variable");
});

test("env { } on a script and a named prompt scopes like a use list; host reads are grant references", async () => {
  const t = await tokenizeSource(
    [
      'const db = { name: "app", host: "localhost" }',
      "script migrate env {",
      '  DATABASE_URL: "postgres://${host.DB_USER}@${db.host}/${db.name}"',
      "  PGHOST: db.host",
      "} = 'psql \"$DATABASE_URL\"'",
      "export prompt work(task) env {",
      "  ANTHROPIC_API_KEY: host.ANTHROPIC_API_KEY_WORK",
      "  GITHUB_TOKEN",
      '} = """',
      "  ${task}",
      '"""',
      "prompt analyze(log) env { GITHUB_TOKEN } = \"${log}\"",
      "script flat use GITHUB_TOKEN NPM_TOKEN = 'gh pr list'",
      "",
    ].join("\n"),
  );
  assert.ok(scopeCount(t, "env", "keyword.control.use.jaiph") >= 3, "`env` scopes like `use` on scripts and prompts");
  assert.ok(hasScope(t, "use", "keyword.control.use.jaiph"), "a flat `use` list still scopes `use`");
  assert.ok(hasScope(t, "migrate", "entity.name.function.script.jaiph"), "the script head before env { is a script name");
  assert.ok(hasScope(t, "work", "entity.name.function.prompt.jaiph"), "the prompt head before env { is a prompt name");
  assert.ok(hasScope(t, "analyze", "entity.name.function.prompt.jaiph"));
  for (const key of ["DATABASE_URL", "PGHOST", "ANTHROPIC_API_KEY", "DB_USER", "ANTHROPIC_API_KEY_WORK"]) {
    assert.ok(hasScope(t, key, "variable.other.constant.env.jaiph"), `\`${key}\` scopes as an env key`);
  }
  assert.ok(scopeCount(t, "GITHUB_TOKEN", "variable.other.constant.env.jaiph") >= 2, "bare env keys are env keys");
  assert.ok(hasScope(t, "GITHUB_TOKEN NPM_TOKEN", "variable.other.constant.env.jaiph"), "flat use keys are still env keys");
  assert.ok(scopeCount(t, "host", "meta.grant-reference.jaiph") >= 2, "host.KEY and ${host.KEY} are grant references");
  assert.ok(scopeCount(t, "host", "variable.language.host.jaiph") >= 2);
  assert.ok(hasScope(t, "db.host", "variable.other.jaiph"), "a const path value is a variable, not a grant");
});
