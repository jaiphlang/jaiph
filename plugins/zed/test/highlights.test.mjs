// Query-check for the shipped Zed highlight / injection queries.
//
// Drives the real Tree-sitter CLI against the in-repo grammar
// (grammars/tree-sitter-jaiph) and the queries this extension ships
// (languages/jaiph/*.scm), so it fails if either the grammar or a query
// regresses away from the current Jaiph language surface.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN = path.join(HERE, "..");
const GRAMMAR_DIR = path.join(PLUGIN, "..", "..", "grammars", "tree-sitter-jaiph");
const LANG_DIR = path.join(PLUGIN, "languages", "jaiph");
const FIXTURES = path.join(HERE, "fixtures");
const TS = path.join(PLUGIN, "node_modules", ".bin", "tree-sitter");

function ts(args, opts = {}) {
  return execFileSync(TS, args, { cwd: GRAMMAR_DIR, encoding: "utf8", ...opts });
}

// One capture emitted by `tree-sitter query`. `text` is absent for multi-line
// captures (the CLI omits it), which we use to detect multi-line strings.
function runQuery(queryFile, fixture) {
  const out = ts([
    "query",
    path.join(LANG_DIR, queryFile),
    path.join(FIXTURES, fixture),
  ]);
  const caps = [];
  const re =
    /capture: (?:\d+ - )?([\w.]+), start: \((\d+), \d+\), end: \((\d+), \d+\)(?:, text: `([^`]*)`)?/g;
  let m;
  while ((m = re.exec(out)) !== null) {
    caps.push({ name: m[1], startRow: +m[2], endRow: +m[3], text: m[4] });
  }
  return caps;
}

const has = (caps, name, text) =>
  caps.some((c) => c.name === name && c.text === text);

before(() => {
  // Bind grammar.js <-> queries: regenerate src/ so a grammar edit that breaks
  // the queries fails here rather than shipping stale generated parser code.
  ts(["generate"]);
});

test("keywords, comments, and strings highlight in current.jh", () => {
  const caps = runQuery("highlights.scm", "current.jh");

  const keywords = [
    "import", "export", "config", "channel", "script", "def", "use",
    "const", "prompt", "log", "logerr", "logwarn", "fail",
    "return", "recover", "catch", "stdin", "if", "else", "for", "in", "match", "async",
    "returns", "fold",
  ];
  for (const kw of keywords) {
    assert.ok(has(caps, "keyword", kw), `expected "${kw}" to highlight as @keyword`);
  }

  // `run` is not a keyword: calls are bare (`setup_env()`), so `run` never
  // highlights as @keyword anywhere in a .jh file.
  assert.ok(!has(caps, "keyword", "run"), "`run` must not highlight as @keyword");

  // A call is a name immediately followed by `(`: the callee is @function.
  // Bare call (`setup_env()`), def call (`check_deps(...)`), and qualified call
  // (`helpers.scan(...)`) all paint the callee as a function; `run` never does.
  assert.ok(has(caps, "function", "setup_env"), "bare call callee should be @function");
  assert.ok(has(caps, "function", "check_deps"), "def call callee should be @function");
  assert.ok(has(caps, "function", "helpers.scan"), "qualified call callee should be @function");

  // `stdin value -> call(...)` connect: `stdin` is @keyword and the connect
  // arrow `->` is the same @operator token class as a `send … ->` arrow.
  assert.ok(has(caps, "operator", "->"), "connect/send arrow `->` should be @operator");

  // Comments (shebang line is a comment too).
  assert.ok(
    caps.some((c) => c.name === "comment"),
    "expected at least one @comment",
  );

  // Double-quoted strings and one-line `'…'` script bodies.
  assert.ok(has(caps, "string", '"my-project"'), 'expected "my-project" as @string');
  assert.ok(has(caps, "string", "'echo x'"), "one-line script body should be @string");
  // A triple-quoted string spans multiple lines (proves triple_string works).
  assert.ok(
    caps.some((c) => c.name === "string" && c.endRow > c.startRow),
    "expected a multi-line @string (triple-quoted block)",
  );

  // Dotted names (config keys / qualified refs) are @property, so a leading
  // segment like `run` in `run.recover_limit` is NOT mis-highlighted as a keyword.
  assert.ok(has(caps, "property", "run.recover_limit"), "config key should be @property");
  assert.ok(!has(caps, "keyword", "run.recover_limit"), "config key must not be @keyword");

  // Dotted if-subject `answer.risk` tokenizes as one qualified name → @property.
  assert.ok(has(caps, "property", "answer.risk"), "if-subject `answer.risk` should be @property");

  // Named prompt invocation `prompt analyze(log)`: the callee is @function.
  assert.ok(has(caps, "function", "analyze"), "named prompt callee should be @function");
});

test("0.17 surface: types, numeric comparisons, coalesce, and the type keyword", () => {
  const caps = runQuery("highlights.scm", "current.jh");

  // `type` is a keyword; a declared / referenced type name is @type and the
  // scalar builtins are @type.builtin.
  assert.ok(has(caps, "keyword", "type"), "`type` must highlight as @keyword");
  for (const name of ["Report", "Change", "Meta"]) {
    assert.ok(has(caps, "type", name), `type name \`${name}\` must highlight as @type`);
  }
  for (const scalar of ["string", "number"]) {
    assert.ok(has(caps, "type.builtin", scalar), `scalar \`${scalar}\` must highlight as @type.builtin`);
  }
  // `??` coalesce, numeric comparisons `> >=`, and the enum `|` are operators.
  for (const op of ["??", ">", ">=", "|"]) {
    assert.ok(has(caps, "operator", op), `\`${op}\` must highlight as @operator`);
  }
});

test("string / array methods .lines() / .split() / .join() highlight as builtins", () => {
  const caps = runQuery("highlights.scm", "current.jh");
  // `listing.lines()` / `listing.split(",")`: the dotted method token is a builtin.
  assert.ok(has(caps, "function.builtin", "listing.lines"), "`listing.lines(` must be @function.builtin");
  assert.ok(has(caps, "function.builtin", "listing.split"), "`listing.split(` must be @function.builtin");
  // A user callee (`helpers.scan(`) stays @function, not a builtin.
  assert.ok(!has(caps, "function.builtin", "helpers.scan"), "a qualified user call must not be a builtin");
});

test("a multi-hop stdin pipeline captures every arrow and every stage callee", () => {
  const caps = runQuery("highlights.scm", "current.jh");
  // `stdin gen() -> upper() -> count()`: locate the line via its unique last
  // stage callee, then assert BOTH `->` are @operator and all three stage
  // callees are @function on that row. Fails if only the first hop is captured.
  const anchor = caps.find((c) => c.name === "function" && c.text === "count");
  assert.ok(anchor, "`count` stage callee must capture as a @function");
  const row = anchor.startRow;
  const arrows = caps.filter(
    (c) => c.name === "operator" && c.text === "->" && c.startRow === row,
  );
  assert.equal(arrows.length, 2, "both connect arrows on the pipeline line must be @operator");
  for (const callee of ["gen", "upper", "count"]) {
    assert.ok(
      caps.some((c) => c.name === "function" && c.text === callee && c.startRow === row),
      `stage callee \`${callee}\` on the pipeline line must be @function`,
    );
  }
});

test("test-block keywords highlight in current.test.jh", () => {
  const caps = runQuery("highlights.scm", "current.test.jh");
  for (const kw of [
    "test", "mock", "allow_failure",
    "expect_contain", "expect_not_contain", "expect_equal",
  ]) {
    assert.ok(has(caps, "keyword", kw), `expected "${kw}" to highlight as @keyword`);
  }
});

test("stale removed keywords are not highlighted as @keyword", () => {
  const caps = runQuery("highlights.scm", "regression.jh");
  for (const stale of ["wait", "local", "rule", "workflow", "ensure", "inbox", "run"]) {
    assert.ok(!has(caps, "keyword", stale), `\`${stale}\` was removed; must not be @keyword`);
    assert.ok(has(caps, "variable", stale), `\`${stale}\` should highlight as a plain @variable`);
  }
  // `<-` is not the send arrow (`->` only); it is not an operator token, so it
  // must never produce an @operator capture.
  assert.ok(!has(caps, "operator", "<-"), "`<-` must not tokenize as an @operator");
});

test("injections resolve embedded script languages", () => {
  const caps = runQuery("injections.scm", "current.jh");
  assert.ok(has(caps, "language", "bash"), "expected bash-fenced script injection");
  assert.ok(has(caps, "language", "python3"), "expected python3 inline-script injection");
  assert.ok(
    caps.some((c) => c.name === "content"),
    "expected an @content injection region",
  );
  // A tagged fence injects only its tag's language: the shell default must not
  // also claim the body of `bash'''` / `python3'''` (current.jh has no bare
  // fence, so every @content comes from a tagged opener).
  const langs = caps.filter((c) => c.name === "language").length;
  const contents = caps.filter((c) => c.name === "content").length;
  assert.equal(contents, langs, "each tagged fence body must be injected exactly once");
});

test("interpreter tags before the opening quote highlight like their fence", () => {
  const caps = runQuery("highlights.scm", "current.jh");
  // Fenced openers `bash'''` / `python3'''`: the tag and the `'''` fences are @string.
  for (const tag of ["bash", "python3"]) {
    assert.ok(has(caps, "string", tag), `interpreter tag \`${tag}\` should be @string, like its fence`);
    assert.ok(!has(caps, "variable", tag), `interpreter tag \`${tag}\` must not be @variable`);
    assert.ok(!has(caps, "tag", tag), `interpreter tag \`${tag}\` must not get a separate @tag colour`);
  }
  assert.ok(has(caps, "string", "'''"), "fence delimiters should be @string");
  // The tagged one-line body still highlights as a string.
  assert.ok(
    has(caps, "string", "node'console.log(1)'"),
    "tagged one-line script body should be @string",
  );
});

test("extension.toml pins the grammar and references only in-tree files", () => {
  const ext = fs.readFileSync(path.join(PLUGIN, "extension.toml"), "utf8");
  assert.match(ext, /\[grammars\.jaiph\]/, "extension.toml must declare [grammars.jaiph]");
  assert.match(ext, /repository\s*=/, "grammar must be pinned by repository");
  assert.match(ext, /rev\s*=\s*"[0-9a-f]{7,40}"/, "grammar must be pinned by revision");
  assert.match(ext, /path\s*=\s*"grammars\/tree-sitter-jaiph"/, "grammar subdir must be pinned");

  const cfg = fs.readFileSync(path.join(LANG_DIR, "config.toml"), "utf8");
  assert.match(cfg, /grammar\s*=\s*"jaiph"/, "config.toml must select the jaiph grammar");
  assert.match(cfg, /path_suffixes\s*=.*"jh"/, "config.toml must claim the .jh suffix");

  // Every query the extension relies on exists inside plugins/zed.
  for (const f of ["highlights.scm", "injections.scm", "config.toml"]) {
    assert.ok(fs.existsSync(path.join(LANG_DIR, f)), `${f} must exist under languages/jaiph`);
  }
});

test("ALL_CAPS names are constants, never types", () => {
  const caps = runQuery("highlights.scm", "current.jh");
  // `use` env keys and module consts.
  for (const name of ["GITHUB_TOKEN", "NPM_TOKEN", "REPO"]) {
    assert.ok(has(caps, "constant", name), `\`${name}\` must highlight as @constant`);
    assert.ok(!has(caps, "type", name), `\`${name}\` must not highlight as @type`);
  }
  assert.ok(has(caps, "type", "Report"), "a PascalCase name stays @type");
});

test("env { } on a script and a named prompt: keyword, keys, and grant reads; flat use still highlights", () => {
  const caps = runQuery("highlights.scm", "env-clause.jh");
  assert.ok(has(caps, "keyword", "env"), "`env` must highlight as @keyword, like `use`");
  assert.ok(has(caps, "keyword", "use"), "a flat `use` list still highlights `use` as @keyword");
  for (const key of ["DATABASE_URL", "ANTHROPIC_API_KEY", "GITHUB_TOKEN", "NPM_TOKEN"]) {
    assert.ok(has(caps, "constant", key), `env / use key \`${key}\` must highlight as @constant`);
  }
  for (const ref of ["host.DB_URL", "host.ANTHROPIC_API_KEY_WORK", "${host.DB_USER}", "${host.DB_PASSWORD}"]) {
    assert.ok(has(caps, "variable.special", ref), `grant read \`${ref}\` must highlight as @variable.special`);
  }
  assert.ok(!has(caps, "variable.special", "${db.host}"), "a const path in a binding string is not a grant read");
  assert.ok(!has(caps, "type", "host.ANTHROPIC_API_KEY_WORK"), "a grant read is never a type");
});
