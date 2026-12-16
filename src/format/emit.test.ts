import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parsejaiphWithTrivia } from "../parser";
import { emitModule } from "./emit";

function roundTrip(source: string, filePath = "test.jh"): string {
  const { ast, trivia } = parsejaiphWithTrivia(source, filePath);
  return emitModule(ast, trivia);
}

describe("emitModule", () => {
  it("round-trips module-level record / array literal consts", () => {
    const source = [
      'type Tier = { name: "deep" | "quick", model: string }',
      "",
      "const roster: [Tier] = [",
      '  { name: "deep", model: "claude-opus-5-5-with-a-long-model-name-suffix" },',
      '  { name: "quick", model: "claude-sonnet-5-5-with-a-long-model-name-suffix" },',
      "]",
      "",
      "const limits = [1, 2, 3]",
      "",
      'const cfg = { owner: "me", retries: 2 }',
      "",
      "export def main() {",
      '  log "${roster}"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
    // A one-line source that overflows the width is laid out one element per line.
    const oneLine = source.replace(/\[\n  \{ name: "deep"[^\]]*\n\]/, (m) => m.replace(/\n\s*/g, " ").replace(", ]", "]"));
    assert.notEqual(oneLine, source);
    assert.equal(roundTrip(oneLine), source);
  });

  it("formats a minimal workflow", () => {
    const source = [
      "export def main() {",
      "  log \"hello\"",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats imports and channels", () => {
    const source = [
      'import "lib.jh" as lib',
      "",
      "channel findings",
      "",
      "export def main() {",
      "  log \"ok\"",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats rules with comments", () => {
    const source = [
      "# Validates prerequisites.",
      "def project_ready(name) {",
      '  check(arg1)',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats a def return type (named, imported, and nested)", () => {
    const source = [
      'type Review = { status: "approve" | "reject", note: string }',
      "",
      "def skipped(path): Review {",
      '  return { status: "reject", note: "${path}" }',
      "}",
      "",
      "export def main(diff): lib.Review {",
      "  def inner(): Review {",
      "    return r",
      "  }",
      "  return r",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips an async field in a record literal", () => {
    const source = [
      "export def main() {",
      "  const r = { a: async f(), b: g() }",
      '  return "${r.a}"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips a postfix fold in const and return position", () => {
    const source = [
      "export def main(r) {",
      '  const summary = r.chunks fold (acc: string = "", chunk) {',
      '    return "${acc}${chunk}"',
      "  }",
      '  return r.steps ?? [] fold (acc: string = summary, step) {',
      '    return "${acc}${step}"',
      "  }",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips a fold with a record accumulator and starting value", () => {
    const source = [
      "type Acc = { items: [string], note: string }",
      "",
      "export def main(r) {",
      '  const acc = r.steps fold (acc: Acc = { items: [], note: "" }, step) {',
      "    return { items: acc.items, note: step }",
      "  }",
      '  return "${acc.note}"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips a negative number ?? default and parameter default", () => {
    const source = [
      "type R = { count: number? }",
      "",
      "def f(r: R, n: number = -1) {",
      "  const a = r.count ?? -1",
      "  const b = r.count ?? -0.5",
      '  return "${a} ${b} ${n}"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips a ?? coalesce in record / array literal values and a comprehension row (optional values)", () => {
    const source = [
      "export def main(r, files) {",
      '  const field = { o: r.owner ?? "-" }',
      '  const elem = [r.owner ?? "-"]',
      '  const nested = { meta: { o: r.owner ?? "-" } }',
      "  const def = { m: r.meta ?? { owner: \"nobody\" } }",
      '  const rows = [{ p: f.path, o: f.owner ?? "-" } for f in files]',
      "  return rows",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats optional def return types and ?? coalesce with single spaces (optional values)", () => {
    const source = [
      'type R = { name: string?, verdict: "pass" | "fail"?, tags: [string]? }',
      "",
      "def pick(r: R): string? {",
      "  return r.name",
      "}",
      "",
      "export def main(r: R) {",
      '  log "hi ${r.name ?? "Josh"}"',
      '  const d = r.name ?? "D"',
      "  const m = r.meta ?? { owner: \"nobody\" }",
      "  if r.verdict ?? \"pass\" == \"fail\" {",
      "    log \"f\"",
      "  }",
      "  for t in r.tags ?? [] {",
      '    log "${t}"',
      "  }",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats array and scalar def return types", () => {
    const source = [
      "def tags(): [string] {",
      "  return r",
      "}",
      "",
      "def name(): string {",
      "  return r",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats scripts with shebang", () => {
    const source = [
      "script my_script = '''",
      "#!/usr/bin/env python3",
      'print("hello")',
      "'''",
      "",
    ].join("\n");
    const expected = [
      "script my_script = '''",
      "  #!/usr/bin/env python3",
      '  print("hello")',
      "'''",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), expected);
  });

  it("dedents indented fenced script bodies and re-indents on format", () => {
    const source = [
      "script heredoc_demo = '''",
      "  cat <<'EOF'",
      "  line one",
      "  EOF",
      "'''",
      "",
      "export def main() {",
      "  bash'''",
      "  echo inline",
      "  '''()",
      "}",
      "",
    ].join("\n");
    const expected = [
      "script heredoc_demo = '''",
      "  cat <<'EOF'",
      "  line one",
      "  EOF",
      "'''",
      "",
      "export def main() {",
      "  bash'''",
      "    echo inline",
      "  '''()",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), expected);
  });

  it("keeps interpreter-tag prefixes on one-line and fenced scripts", () => {
    const source = [
      "script hello = python3'print(1)'",
      "",
      "script report = node'''",
      "  console.log(1)",
      "'''",
      "",
      "export def main() {",
      "  node'console.log(2)'()",
      "  const x = python3'print(3)'(\"a\")",
      "  log python3'print(4)'()",
      "  stdin x -> python3'import sys; print(sys.stdin.read())'()",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats const with different RHS types", () => {
    const source = [
      "export def main(name) {",
      '  const n = "${arg1}"',
      '  const out = helper(n)',
      "  log out",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats run with catch block", () => {
    const source = [
      "export def main() {",
      "  ci_passes() catch (failure) {",
      '    prompt "fix it"',
      "  }",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats async run", () => {
    const source = [
      "export def main() {",
      "  async worker()",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips a stdin connect form (quoted literal is preserved)", () => {
    const source = [
      "export def main(content) {",
      '  stdin "${content}" -> save(path)',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("preserves a bare-identifier stdin operand (does not rewrite to quoted interpolation)", () => {
    const bare = [
      "export def main(content) {",
      "  stdin content -> save(path)",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(bare), bare);
    // Idempotent: a second pass is a fixed point.
    assert.equal(roundTrip(roundTrip(bare)), bare);
  });

  it("preserves a bare dotted stdin operand", () => {
    const source = [
      "export def main() {",
      "  stdin result.notes -> save(path)",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("emits a stdin connect form on an inline script", () => {
    const source = [
      "export def main(content) {",
      "  stdin \"${content}\" -> 'cat'()",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips a one-hop stdin producer call (stdin <call>() -> script())", () => {
    const source = [
      "script producer = 'echo hi'",
      "",
      "script sink = 'cat'",
      "",
      "export def main(text) {",
      "  stdin producer() -> sink()",
      "  stdin analyze(text) -> sink()",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats return statement", () => {
    const source = [
      "export def main() {",
      '  return "${result}"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats send with various RHS", () => {
    const source = [
      "channel findings",
      "",
      "export def main() {",
      '  send echo "hello" -> findings',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats config block", () => {
    const source = [
      "config {",
      '  agent.backend = "claude"',
      "}",
      "",
      "export def main() {",
      '  log "ok"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("keeps config string values quoted or bare exactly as written", () => {
    // `"${model}"` must stay a quoted string; it is never rewritten to bare `model`.
    const source = [
      "config {",
      '  agent.model = "${model}"',
      "  agent.command = cmd",
      '  agent.backend = "claude"',
      "}",
      "",
      'const model = "sonnet"',
      "",
      'const cmd = "claude"',
      "",
      "export def main() {",
      "  config {",
      '    agent.model = "${model}"',
      "    agent.command = ${cmd}",
      "  }",
      '  log "ok"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips backslashes and escaped quotes in every single-line string context", () => {
    const source = [
      "config {",
      '  run.logs_dir = "C:\\logs \\"x\\""',
      "}",
      "",
      'const top = "a\\d \\"q\\""',
      "",
      "export def main(k) {",
      '  log "re: \\d+ say \\"hi\\""',
      "  const m = match k {",
      '    "a\\b \\"c\\"" => "hit"',
      '    _ => "miss"',
      "  }",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("writes a multi-line call argument back as a \"\"\" block, never a one-line string", () => {
    const source = [
      "export def main() {",
      "  const a = echo1(",
      '    """',
      '    line one "q"',
      "    two \\d",
      '    """',
      "  )",
      "}",
      "",
    ].join("\n");
    const expected = [
      "export def main() {",
      '  const a = echo1("""',
      '    line one "q"',
      "    two \\d",
      '  """)',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), expected);
    assert.equal(roundTrip(expected), expected);
  });

  it("round-trips test-DSL strings and a multi-line test const", () => {
    const source = [
      'test "says \\"hi\\"" {',
      '  const expected = """',
      '    line "one"',
      "    two \\d",
      '  """',
      '  mock prompt "re \\d \\"q\\""',
      '  const out = main("x \\d")',
      '  expect_contain out "\\d"',
      "  expect_equal out expected",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source, "t.test.jh"), source);
  });

  it("keeps a one-line mock prompt block on one line and a multiline block multiline", () => {
    const oneLine = [
      'test "one" {',
      '  mock prompt { "a" => "x", _ => "z" }',
      "}",
      "",
    ].join("\n");
    const multiLine = [
      'test "multi" {',
      "  mock prompt {",
      '    "a" => "x"',
      "    _ => \"z\"",
      "  }",
      "}",
      "",
    ].join("\n");
    // One-line stays one line, multiline stays multiline, and both are idempotent.
    assert.equal(roundTrip(oneLine, "t.test.jh"), oneLine);
    assert.equal(roundTrip(roundTrip(oneLine, "t.test.jh"), "t.test.jh"), oneLine);
    assert.equal(roundTrip(multiLine, "t.test.jh"), multiLine);
    assert.equal(roundTrip(roundTrip(multiLine, "t.test.jh"), "t.test.jh"), multiLine);
  });

  it("round-trips typed test-step arguments and field reads", () => {
    const source = [
      'test "typed" {',
      '  const out = a.f([{ provider: "claude", ok: true }], sample, "x (y), z") allow_failure',
      "  const deep = out.tiers.deep",
      '  const first = out.picks[0] ?? "none"',
      "  const n = out.picks.length",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source, "t.test.jh"), source);
    // A multi-line literal argument is written on one line, as in a def body.
    const multi = ['test "m" {', "  a.f([", "    { k: 1 },", "  ])", "}", ""].join("\n");
    assert.equal(roundTrip(multi, "t.test.jh"), ['test "m" {', "  a.f([{ k: 1 }])", "}", ""].join("\n"));
  });

  it("keeps a call arm with a comma inside a one-line mock prompt block", () => {
    const source = [
      'test "call" {',
      '  mock prompt { "a" => f(x, y), _ => "z" }',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source, "t.test.jh"), source);
  });

  it("is a bit-for-bit no-op on a first-agent const = prompt triple-quoted def body", () => {
    // The shebang is CLI-only trivia (see docs/cli.md), so the module body here
    // omits it. A formatter that collapses `prompt """ … """` to a double-quoted
    // string, moves the closing `"""` off 2 spaces, drops the blank line before
    // `return`, or substitutes/escapes `${name}` must fail this test. Body lines
    // at the canonical one-level indent (relative to the surrounding scope) are
    // a fixed point.
    const source = [
      "export def hello(name) {",
      '  const response = prompt """',
      "    Say hello to ${name} and provide a fun fact about a person with the same name.",
      "    Respond with a single line. Do not inspect files or run tools.",
      '  """',
      "",
      "  return response",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
    // Idempotent: a second pass is a fixed point.
    assert.equal(roundTrip(roundTrip(source)), source);
  });

  it("re-indents under-indented triple-quoted prompt bodies by one level", () => {
    const under = [
      "export def main(counts) {",
      '  const report = prompt """',
      "  Explain this source-tree composition:",
      "  ${counts}",
      '  """',
      "  return report",
      "}",
      "",
    ].join("\n");
    const canonical = [
      "export def main(counts) {",
      '  const report = prompt """',
      "    Explain this source-tree composition:",
      "    ${counts}",
      '  """',
      "  return report",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(under), canonical);
    assert.equal(roundTrip(canonical), canonical);
  });

  it("round-trips top-level const with quotes in a triple-quoted body", () => {
    const source = [
      "const prompt_text = \"\"\"",
      "Say: \"Greetings! I am [model name].\"",
      '"""',
      "",
      "export def main() {",
      '  log "ok"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("does not insert blank lines between consecutive config-leading # lines", () => {
    const source = [
      "#",
      "# Header line.",
      "#",
      "",
      "config {",
      '  agent.backend = "cursor"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("respects custom indent", () => {
    const input = [
      "export def main() {",
      "  log \"hello\"",
      "}",
      "",
    ].join("\n");
    const expected = [
      "export def main() {",
      "    log \"hello\"",
      "}",
      "",
    ].join("\n");
    const { ast, trivia } = parsejaiphWithTrivia(input, "test.jh");
    assert.equal(emitModule(ast, trivia, { indent: 4 }), expected);
  });

  it("reorders out-of-order definitions to canonical order", () => {
    const input = [
      "config {",
      '  agent.backend = "claude"',
      "}",
      "",
      'import "lib.jh" as lib',
      "",
      "channel findings",
      "",
      "export def main() {",
      '  log "ok"',
      "}",
      "",
    ].join("\n");
    const expected = [
      'import "lib.jh" as lib',
      "",
      "config {",
      '  agent.backend = "claude"',
      "}",
      "",
      "channel findings",
      "",
      "export def main() {",
      '  log "ok"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(input), expected);
  });

  it("preserves rule / workflow / script order from source", () => {
    const source = [
      "def w() {",
      '  log "hi"',
      "}",
      "",
      "def r() {",
      "  w()",
      "}",
      "",
      "script s = 'echo s'",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("preserves a top-level comment before declarations across blank lines", () => {
    const source = [
      "# About this module",
      "",
      "def r() {",
      "  w()",
      "}",
      "",
      "def w() {",
      '  log "x"',
      "}",
      "",
    ].join("\n");
    // Blank lines only between top-level sections; attached comments sit directly above their decl.
    const expected = [
      "# About this module",
      "def r() {",
      "  w()",
      "}",
      "",
      "def w() {",
      '  log "x"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), expected);
  });

  it("is idempotent", () => {
    const source = [
      "# A comment",
      "def check() {",
      "  impl()",
      "}",
      "",
      "export def main() {",
      "  check()",
      '  log "done"',
      "}",
      "",
    ].join("\n");
    const first = roundTrip(source);
    const second = roundTrip(first);
    assert.equal(first, second);
  });

  it("formats fail step", () => {
    const source = [
      "export def main() {",
      '  fail "something went wrong"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("preserves # comments inside config blocks and round-trips", () => {
    const source = [
      "config {",
      "  # note",
      '  agent.backend = "cursor"',
      "}",
      "",
      "export def main() {",
      '  log "ok"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("preserves trailing top-level # comments at end of file", () => {
    const source = [
      "export def main() {",
      '  log "ok"',
      "}",
      "",
      "# trailing",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("emits bare log identifier as log name not quoted interpolation", () => {
    const source = [
      "export def main() {",
      "  log review",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats channel routing", () => {
    const source = [
      "channel findings -> analyst",
      "",
      "export def main() {",
      "  scanner()",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats a typed channel with routes (typed-records 9/11)", () => {
    const source = [
      "channel findings: Finding -> analyst, reviewer",
      "",
      "type Finding = { path: string }",
      "",
      "export def main() {",
      "  send { path: \"a\" } -> findings",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats a typed channel without routes", () => {
    const source = [
      "channel findings: Finding",
      "",
      "type Finding = { path: string }",
      "",
      "export def main() {",
      "  send { path: \"a\" } -> findings",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats prompt with returns", () => {
    const source = [
      "export def main() {",
      "  const result = prompt \"classify\" returns { role: string }",
      "  log result",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips a script list returns unquoted; a quoted list prints unquoted", () => {
    const source = [
      "script names = 'cat x' returns [string]",
      "",
      "script recs = '''",
      "  cat x",
      "'''",
      "returns [R]",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
    assert.equal(roundTrip(`script names = 'cat x' returns [string]\n`), "script names = 'cat x' returns [string]\n");
  });

  it("keeps a prompt's list schema quoted (a prompt has no unquoted list form)", () => {
    const source = [
      "export def main() {",
      '  const xs = prompt "list" returns [string]',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("keeps a one-line script's returns on the next line", () => {
    const source = [
      "script mk = 'cat x'",
      "returns R",
      "",
      "script py = python3'print(1)'",
      'returns { a: number }',
      "",
      "script same = 'cat x' returns R",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats const captures", () => {
    const source = [
      "export def main() {",
      "  const response = check()",
      "  const out = helper()",
      "  log response",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats match with triple-quoted arm body", () => {
    const source = [
      "export def main() {",
      '  const x = "ok"',
      "  return match x {",
      '    "ok" => """',
      "line one",
      "line two",
      '  """',
      '    _ => "default"',
      "  }",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("preserves mixed workflow/rule/script interleaved order", () => {
    const source = [
      "def dispatch() {",
      '  log "dispatching"',
      "}",
      "",
      "def is_ready() {",
      "  dispatch()",
      "}",
      "",
      "script helper = 'echo ok'",
      "",
      "def finalize() {",
      '  log "done"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("preserves comments before each top-level declaration type", () => {
    const source = [
      "# A workflow",
      "def w() {",
      '  log "w"',
      "}",
      "",
      "# A rule",
      "def r() {",
      "  w()",
      "}",
      "",
      "# A script",
      "script s = 'echo s'",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("preserves comments before top-level const declarations", () => {
    const source = [
      "# Project name",
      "const project = my-project",
      "",
      "export def main() {",
      "  log project",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("hoists imports and channels while preserving non-hoisted order", () => {
    const source = [
      "def first() {",
      '  log "1"',
      "}",
      "",
      'import "lib.jh" as lib',
      "",
      "def middle() {",
      "  first()",
      "}",
      "",
      "channel events",
      "",
      "script last = 'echo last'",
      "",
    ].join("\n");
    const expected = [
      'import "lib.jh" as lib',
      "",
      "channel events",
      "",
      "def first() {",
      '  log "1"',
      "}",
      "",
      "def middle() {",
      "  first()",
      "}",
      "",
      "script last = 'echo last'",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), expected);
  });

  it("formats match with single-line arms round-trip", () => {
    const source = [
      "export def main() {",
      '  const x = "ok"',
      "  return match x {",
      '    "ok" => "yes"',
      '    _ => "no"',
      "  }",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips run with single recover statement", () => {
    const source = [
      "export def main() {",
      '  deploy() recover (err) log "fixing"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips run with multiline recover block", () => {
    const source = [
      "export def main() {",
      "  deploy() recover (err) {",
      '    log "fixing"',
      "    fix()",
      "  }",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips config with run.recover_limit", () => {
    const source = [
      "config {",
      "  run.recover_limit = 5",
      "}",
      "",
      "export def main() {",
      '  log "ok"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips const capture with run async", () => {
    const source = [
      "export def main() {",
      "  const h = async foo()",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips async with recover block", () => {
    const source = [
      "export def main() {",
      "  async foo() recover (err) {",
      '    log "repair"',
      "  }",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips async with multi-line recover block", () => {
    const source = [
      "export def main() {",
      "  async foo() recover (err) {",
      '    log "repairing"',
      "    fix_it()",
      "  }",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("preserves bare identifier return (does not rewrite as ${var} interpolation)", () => {
    const source = [
      "export def main() {",
      '  const response = "hi"',
      "  return response",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("preserves bare dotted identifier return (does not rewrite as ${base.field})", () => {
    const source = [
      "export def main() {",
      '  const r = prompt "go" returns { ok: bool }',
      "  return r.ok",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it('preserves explicit "${var}" return form when authored that way', () => {
    const source = [
      "export def main() {",
      '  const response = "hi"',
      '  return "${response}"',
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("formats if/else with canonical `} else {` on one line", () => {
    const source = [
      "export def main(status) {",
      '  if status == "ok" {',
      '    log "healthy"',
      "  } else {",
      '    logerr "unhealthy: ${status}"',
      "  }",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("preserves an `else if` chain instead of rewriting it as nested if/else", () => {
    const source = [
      "export def main(status) {",
      '  if status == "ok" {',
      '    log "healthy"',
      '  } else if status == "warn" {',
      '    logwarn "degraded"',
      "  } else {",
      '    logerr "unhealthy"',
      "  }",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
    // idempotent across a second pass
    assert.equal(roundTrip(roundTrip(source)), source);
  });

  it("if/else is idempotent across two format passes", () => {
    const source = [
      "export def main(status) {",
      '  if status == "ok" {',
      '    log "healthy"',
      "  } else {",
      '    logerr "unhealthy: ${status}"',
      "  }",
      "}",
      "",
    ].join("\n");
    const once = roundTrip(source);
    const twice = roundTrip(once);
    assert.equal(twice, once);
  });

  it("preserves quotes on top-level const string values regardless of spaces", () => {
    const source = [
      'const p = "some/path with space.md"',
      "",
      'const q = ".jaiph/tmp/x.md"',
      "",
      "const MAX = 3",
      "",
      "export def main() {",
      "  log p",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("top-level const quoting is idempotent across two format passes", () => {
    const source = [
      'const p = "some/path with space.md"',
      "",
      'const q = ".jaiph/tmp/x.md"',
      "",
      "const MAX = 3",
      "",
      "export def main() {",
      "  log p",
      "}",
      "",
    ].join("\n");
    const once = roundTrip(source);
    const twice = roundTrip(once);
    assert.equal(twice, once);
    assert.equal(once, source);
  });

  it("preserves top-level const value bit-for-bit across format (so ${q} interpolation is identical)", () => {
    const source = [
      'const q = ".jaiph/tmp/x.md"',
      "",
      'const p = "some/path with space.md"',
      "",
      "const MAX = 3",
      "",
      "export def main() {",
      '  log "${q}"',
      "}",
      "",
    ].join("\n");
    const before = parsejaiphWithTrivia(source, "test.jh").ast;
    const formatted = roundTrip(source);
    const after = parsejaiphWithTrivia(formatted, "test.jh").ast;
    assert.equal(after.envDecls!.length, before.envDecls!.length);
    for (let i = 0; i < before.envDecls!.length; i++) {
      assert.equal(after.envDecls![i].name, before.envDecls![i].name);
      assert.equal(after.envDecls![i].value, before.envDecls![i].value);
    }
    assert.equal(before.envDecls![0].value, ".jaiph/tmp/x.md");
  });

  it("preserves a trailing # comment after every statement form", () => {
    const source = [
      "channel ch -> sink",
      "",
      "export def main(input) {",
      '  const a = "v"  # literal value',
      "  const b = helper(input)  # managed capture",
      "  const y = 'date +%s'()  # inline script capture",
      "  helper(input)  # bare call",
      "  log input  # bare identifier",
      '  log "processing ${input}"  # quoted string',
      '  logerr "oops"  # logerr string',
      "  async task()  # async call",
      '  send "payload" -> ch  # send to channel',
      '  if input == "a" {  # comment after block opener',
      '    log "branch a"  # nested statement',
      "  }",
      "  for line in input {  # for block opener",
      "    log line",
      "  }",
      "  return input  # bare return",
      "}",
      "",
      "def helper(x) {",
      "  return x",
      "}",
      "",
      "def task() {",
      '  return "t"',
      "}",
      "",
      "def sink(m) {",
      "  log m",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("normalises a one-space trailing comment to two spaces and is then idempotent", () => {
    const source = ['export def main() {', '  log "x" # c', "}", ""].join("\n");
    const expected = ['export def main() {', '  log "x"  # c', "}", ""].join("\n");
    assert.equal(roundTrip(source), expected);
    assert.equal(roundTrip(expected), expected);
  });

  it("round-trips array indexing and length (xs[i], xs.length, m[0][1], chaining)", () => {
    const source = [
      "type Item = { name: string }",
      "",
      "type R = { items: [Item], tags: [string]? }",
      "",
      "export def main(r: R, i: number) {",
      '  const xs: [string] = ["a", "b"]',
      '  log "first=${xs[0] ?? "none"}"',
      '  log "nth=${xs[i] ?? "none"}"',
      '  log "len=${xs.length}"',
      '  const last = xs[i] ?? "oob"',
      '  log "${last}"',
      '  const m: [[string]] = [["x"], ["y", "z"]]',
      '  log "nested=${m[0][1] ?? "-"}"',
      '  log "chain=${r.items[0].name ?? ""}"',
      '  log "tags=${r.tags.length ?? 0}"',
      "}",
      "",
    ].join("\n");
    // Already in canonical form: one pass is a no-op and the second is stable.
    const once = roundTrip(source);
    assert.equal(once, source);
    assert.equal(roundTrip(once), once);
  });

  it("round-trips list comprehensions on one line", () => {
    const source = [
      "export def main(r) {",
      "  const names = [f.name for f in r.files]",
      "  const reviews = [review(f) for f in r.files]",
      "  const fast = [async review(f) for f in r.files]",
      '  const owners = [f.owner ?? "-" for f in r.files]',
      '  const src = [f.path for f in r.files if f.kind == "src"]',
      "  const safe = [f.name for f in r.files ?? []]",
      "  return names",
      "}",
      "",
    ].join("\n");
    const once = roundTrip(source);
    assert.equal(once, source);
    assert.equal(roundTrip(once), once);
  });

  it("round-trips a comprehension as a call argument and a send payload", () => {
    const source = [
      "channel out",
      "",
      "export def main(r) {",
      "  show([f.name for f in r.files])",
      "  send [f.path for f in r.files] -> out",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });

  it("round-trips numeric comparisons in `if` and a comprehension filter", () => {
    const source = [
      "export def main(r, limit) {",
      "  if r.score < 7 {",
      '    log "a"',
      "  }",
      "  if r.score >= limit {",
      '    log "b"',
      "  }",
      "  if r.count == 0 {",
      '    log "c"',
      "  }",
      "  if r.score ?? 0 <= 0.5 {",
      '    log "d"',
      "  }",
      "  const big = [i.note for i in r.issues if i.severity >= 3]",
      "}",
      "",
    ].join("\n");
    const once = roundTrip(source);
    assert.equal(once, source);
    assert.equal(roundTrip(once), once);
  });

  it("round-trips `true` / `false` in `if`, `else if`, a filter and match arms", () => {
    const source = [
      "export def main(r) {",
      "  if r.ok == true {",
      '    log "a"',
      "  } else if r.ok != false {",
      '    log "b"',
      "  }",
      "  if r.maybe ?? false == true {",
      '    log "c"',
      "  }",
      "  const ids = [x.id for x in r.items if x.ok == true]",
      "  const m = match r.ok {",
      '    true => "T"',
      '    false | true => "F"',
      '    _ => "?"',
      "  }",
      "}",
      "",
    ].join("\n");
    const once = roundTrip(source);
    assert.equal(once, source);
    assert.equal(roundTrip(once), once);
  });

  it("round-trips a `${[ … ].join(sep)}` / `.length` comprehension in a string", () => {
    const source = [
      "export def main(r) {",
      '  log "paths: ${[f.path for f in r.files].join(", ")}"',
      '  const n = "count: ${[f.path for f in r.files].length}"',
      "}",
      "",
    ].join("\n");
    const once = roundTrip(source);
    assert.equal(once, source);
    assert.equal(roundTrip(once), once);
  });

  it("round-trips an if string operand with an escaped quote", () => {
    const source = [
      "export def main(x) {",
      '  if x == "a\\"b" {',
      '    log "eq"',
      "  }",
      "}",
      "",
    ].join("\n");
    assert.equal(roundTrip(source), source);
  });
});
