import test from "node:test";
import assert from "node:assert/strict";
import { emitModule } from "../src/format";
import { parsejaiphWithTrivia } from "../src/parser";
import { collectSources } from "./jaiph-corpus";

// Formatter property test over every Jaiph source in the repo. For each source
// that parses, `jaiph format` must (1) produce output that parses, (2) be
// idempotent, and (3) not change the program: the re-parsed AST equals the
// original AST, ignoring only source positions. This catches the formatter
// guessing a source form from the AST (re-escaping strings, rewriting quoted
// values to bare ones) and dropping nodes (catch / recover on inline scripts).
//
// Sources: tracked *.jh files, compiler-txtar valid inputs, e2e heredocs
// (`e2e::file "x.jh" <<'EOF'`), and ```jaiph / ```jh blocks in docs. Snippets
// that do not parse on their own (error examples, fragments) are skipped.

/** AST with source positions removed, so only program meaning is compared. */
function shape(ast: unknown): string {
  return JSON.stringify(ast, (key, value) =>
    key === "loc" || key === "sourceLoc" || key === "opLoc" || key === "filePath" ? undefined : value,
  );
}

function format(source: string, filePath: string): { text: string; ast: unknown } {
  const { ast, trivia } = parsejaiphWithTrivia(source, filePath);
  return { text: emitModule(ast, trivia), ast };
}

test("jaiph format round-trips every Jaiph source in the repo without changing the program", () => {
  const sources = collectSources();
  assert.ok(sources.length > 300, `expected a broad corpus, found ${sources.length} sources`);

  const failures: string[] = [];
  let checked = 0;
  for (const [name, source] of sources) {
    const filePath = name.includes(".test.jh") ? "x.test.jh" : "x.jh";
    let first: { text: string; ast: unknown };
    try {
      first = format(source, filePath);
    } catch {
      continue; // not a standalone program (error example or fragment)
    }
    checked += 1;
    let second: { text: string; ast: unknown };
    try {
      second = format(first.text, filePath);
    } catch (err) {
      failures.push(`${name}: formatted output does not parse: ${(err as Error).message.split("\n")[0]}`);
      continue;
    }
    if (second.text !== first.text) {
      failures.push(`${name}: not idempotent`);
    } else if (shape(second.ast) !== shape(first.ast)) {
      failures.push(`${name}: formatting changed the program (AST differs)`);
    }
  }
  assert.ok(checked > 300, `expected most sources to parse, only ${checked} did`);
  assert.deepEqual(failures, [], `formatter round-trip failures:\n${failures.join("\n")}`);
});

test("jaiph format: short record types stay one line, long ones break per field — idempotently", () => {
  // Short record: fits within the width rule, stays on one line.
  const short = 'type Small = { a: string, b: number? }\n\nexport def main() {\n  log "x"\n}\n';
  const sf = format(short, "x.jh");
  assert.equal(sf.text, short, "short record type should already be canonical (one line)");
  assert.equal(format(sf.text, "x.jh").text, sf.text, "short record type format is idempotent");

  // Long record: exceeds the width rule, breaks to one field per line with
  // trailing commas; a nested named type reference is preserved.
  const long = [
    'type Change = { path: string }',
    'type Big = { status: "approve" | "reject" | "unsure", summary: string, author: string, reviewed_at: string, changes: [Change] }',
    'export def main() {',
    '  const r = prompt "x" returns Big',
    '  log "${r.status}"',
    '}',
    '',
  ].join("\n");
  const lf = format(long, "x.jh");
  assert.match(lf.text, /type Big = \{\n {2}status: "approve" \| "reject" \| "unsure",\n/, "long record breaks per field");
  assert.match(lf.text, /\n {2}changes: \[Change\],\n\}/, "nested type ref preserved with trailing comma");
  assert.match(lf.text, /returns Big\b/, "returns TypeName stays unquoted");
  assert.equal(format(lf.text, "x.jh").text, lf.text, "long record type format is idempotent");
  assert.equal(shape(format(lf.text, "x.jh").ast), shape(lf.ast), "format does not change the program");
});

test("jaiph format: optional fields emit a T? type suffix, inline and broken, idempotently", () => {
  // Inline: the `?` sits after the whole field type (enum, nested record, array).
  const inline =
    'type Flags = { verdict: "pass" | "fail"?, inner: { x: string }?, tags: [string]? }\n\nexport def main() {\n  log "x"\n}\n';
  const f = format(inline, "x.jh");
  assert.equal(f.text, inline, "optional T? fields stay canonical on one line");
  assert.equal(format(f.text, "x.jh").text, f.text, "optional T? inline format is idempotent");

  // Broken: a long record with an optional nested record breaks per field, and
  // the `?` trails the field's closing brace.
  const long = [
    'type Big = { lead: string, meta: { owner_name: string, team_name: string, slack_channel_name: string, pager_duty_key: string, escalation_policy: string }?, note: string? }',
    "export def main() {",
    '  log "x"',
    "}",
    "",
  ].join("\n");
  const lf = format(long, "x.jh");
  assert.match(lf.text, /\n {2}note: string\?,\n\}/, "trailing optional scalar field keeps its ? suffix");
  assert.match(lf.text, /\n {2}\}\?,\n/, "broken optional nested record puts ? after the closing brace");
  assert.equal(format(lf.text, "x.jh").text, lf.text, "broken optional format is idempotent");
  assert.equal(shape(format(lf.text, "x.jh").ast), shape(lf.ast), "format does not change the program");
});

test("jaiph format: every type position prints through the one type printer, idempotently", () => {
  // Loose spacing at every position: import-script / script / named-prompt /
  // prompt-step returns, type declarations, channel payloads, module and def
  // const annotations, def parameters and return types (incl. T? on a nested
  // def), named-prompt parameters, and fold accumulators.
  const loose = [
    'import script "./load.py" as load returns {ok:boolean,rows:[{id:number}]}',
    'type Review = { status: "approve"|"reject", changes: [ { path: string, note: string? } ] }',
    "channel findings: [ Review ]",
    'const tiers: [{name:string}] = [{ name: "a" }]',
    "script names = 'cat x' returns [ Review ]",
    'prompt ask(topic, n:number = 3) = "Ask ${topic}" returns {answer:"yes"|"no"}',
    "",
    "def check(r: Review, note: string?, tags: [string] = []): Review? {",
    "  const one: {a:[[string]]} = { a: [] }",
    '  const v = prompt "x" returns {verdict:"pass"|"fail"}',
    "  const total = tags fold (acc:number? = 0, t) {",
    "    return acc",
    "  }",
    "  def inner(): Review? {",
    "    return r",
    "  }",
    "  return r",
    "}",
    "",
  ].join("\n");
  const canonical = [
    'import script "./load.py" as load returns { ok: boolean, rows: [{ id: number }] }',
    "",
    "channel findings: [Review]",
    "",
    'type Review = { status: "approve" | "reject", changes: [{ path: string, note: string? }] }',
    "",
    'const tiers: [{ name: string }] = [{ name: "a" }]',
    "",
    "script names = 'cat x' returns [Review]",
    "",
    'prompt ask(topic, n: number = 3) = "Ask ${topic}" returns { answer: "yes" | "no" }',
    "",
    "def check(r: Review, note: string?, tags: [string] = []): Review? {",
    "  const one: { a: [[string]] } = { a: [] }",
    '  const v = prompt "x" returns { verdict: "pass" | "fail" }',
    "  const total = tags fold (acc: number? = 0, t) {",
    "    return acc",
    "  }",
    "  def inner(): Review? {",
    "    return r",
    "  }",
    "  return r",
    "}",
    "",
  ].join("\n");
  const f = format(loose, "x.jh");
  assert.equal(f.text, canonical);
  assert.equal(format(canonical, "x.jh").text, canonical, "canonical type syntax is a fixed point");
  assert.equal(shape(format(f.text, "x.jh").ast), shape(f.ast), "format does not change the program");
});

test("jaiph format: typed def parameters round-trip with single spaces, idempotently", () => {
  const src = [
    'type Review = { status: "approve" | "reject", changes: [string] }',
    "",
    "def apply(r: Review, note) {",
    '  log "${r.status}"',
    "}",
    "",
    "export def main(r: Review, flags: [string]) {",
    "  apply(r, \"ok\")",
    "}",
    "",
  ].join("\n");
  const f = format(src, "x.jh");
  assert.match(f.text, /def apply\(r: Review, note\) \{/, "typed and untyped params emit with a single space");
  assert.match(f.text, /export def main\(r: Review, flags: \[string\]\) \{/, "array-typed param round-trips");
  assert.equal(format(f.text, "x.jh").text, f.text, "typed-param format is idempotent");
  assert.equal(shape(format(f.text, "x.jh").ast), shape(f.ast), "format does not change the program");
});

test("jaiph format: script `returns T` round-trips on each declaration form", () => {
  // Authored in the formatter's canonical declaration order (script imports,
  // then imports, then types, then scripts, then defs) so the only thing under
  // test is the `returns` layout, not declaration reordering.
  const src = [
    'import script "./load.py" as load returns lib.Config',
    'import script "./fetch.py" as fetch env { TOKEN } returns Config',
    'import "./lib.jh" as lib',
    "",
    "type Config = { name: string, port: number }",
    "",
    "script one = 'cat config.json' returns Config",
    "",
    "script many = '''",
    "cat config.json",
    "'''",
    "returns Config",
    "",
    'script schema = \'cat x\' returns { ok: boolean }',
    "",
    "export def main() {",
    "  const c = one()",
    '  log "${c.name}"',
    "}",
    "",
  ].join("\n");
  const f = format(src, "x.jh");
  // Each form is emitted verbatim: env before the body, returns after it.
  assert.match(f.text, /import script "\.\/load\.py" as load returns lib\.Config/);
  assert.match(f.text, /import script "\.\/fetch\.py" as fetch env \{ TOKEN \} returns Config/);
  assert.match(f.text, /script one = 'cat config\.json' returns Config/);
  assert.match(f.text, /'''\nreturns Config/, "fenced returns goes on the line after the closing fence");
  assert.match(f.text, /script schema = 'cat x' returns \{ ok: boolean \}/);
  assert.equal(format(f.text, "x.jh").text, f.text, "script returns format is idempotent");
  assert.equal(shape(format(f.text, "x.jh").ast), shape(f.ast), "format does not change the program");
});

test("the \\$ escape round-trips verbatim across string positions", () => {
  const src = [
    "export def main(n) {",
    '  log "cost \\$5 and \\${HOME} and \\$(date)"',
    '  const c = "price \\$10"',
    '  return "\\$ then ${n}"',
    "}",
    "",
  ].join("\n");
  const f = format(src, "x.jh");
  // `\$` stays exactly as written (not decoded, not re-escaped) and is idempotent.
  assert.match(f.text, /log "cost \\\$5 and \\\$\{HOME\} and \\\$\(date\)"/);
  assert.match(f.text, /const c = "price \\\$10"/);
  assert.match(f.text, /return "\\\$ then \$\{n\}"/);
  assert.equal(format(f.text, "x.jh").text, f.text, "\\$ escape format is idempotent");
  assert.equal(shape(format(f.text, "x.jh").ast), shape(f.ast), "format does not change the program");
});

test("record / array literals round-trip: short stays one line, long breaks per field", () => {
  const src = [
    "export def main(file) {",
    '  const short = { status: "approve", count: 1, ok: true }',
    "  const long = {",
    '    status: "approve",',
    '    changes: [{ path: "src/a.ts" }, { path: file, note: "needs a second look here" }],',
    "    reviewer: \"a-very-long-reviewer-name-that-pushes-past-the-width\"",
    "  }",
    "  const t: Review = { status: short.status, changes: [] }",
    '  log "${short}"',
    '  log "${long}"',
    '  log "${t}"',
    "}",
    "",
  ].join("\n");
  const f = format(src, "x.jh");
  // Short literal fits on one line; the long one is one field per line.
  assert.match(f.text, /const short = \{ status: "approve", count: 1, ok: true \}/);
  assert.match(f.text, /const long = \{\n\s+status: "approve",/);
  assert.match(f.text, /const t: Review = \{ status: short\.status, changes: \[\] \}/);
  assert.equal(format(f.text, "x.jh").text, f.text, "literal format is idempotent");
  assert.equal(shape(format(f.text, "x.jh").ast), shape(f.ast), "format does not change the program");
});
