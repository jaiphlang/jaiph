import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildScripts } from "../transpiler";

function withTempDir(prefix: string, fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), prefix));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function writeJh(root: string, name: string, lines: string[]): void {
  writeFileSync(join(root, name), lines.join("\n") + "\n");
}

// ---------------------------------------------------------------------------
// Valid interpolation forms (should NOT throw)
// ---------------------------------------------------------------------------

test("valid: ${name} interpolation in log", () => {
  withTempDir("jaiph-str-ok-braced-", (root) => {
    writeJh(root, "m.jh", [
      "export def main(name) {",
      '  log "hello ${name}"',
      "}",
    ]);
    buildScripts(join(root, "m.jh"), join(root, "out"));
  });
});

test("valid: ${arg1} positional in log when workflow declares a parameter", () => {
  withTempDir("jaiph-str-ok-arg1-", (root) => {
    writeJh(root, "m.jh", [
      "export def main(arg1) {",
      '  log "arg is ${arg1}"',
      "}",
    ]);
    buildScripts(join(root, "m.jh"), join(root, "out"));
  });
});

test("valid: escaped backtick in prompt", () => {
  withTempDir("jaiph-str-ok-esc-bt-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  const _ = prompt "escaped backtick: \\`cmd\\`"',
      "}",
    ]);
    buildScripts(join(root, "m.jh"), join(root, "out"));
  });
});

test("valid: $1 in script body (shell context)", () => {
  withTempDir("jaiph-str-ok-script-dollar1-", (root) => {
    writeJh(root, "m.jh", [
      "script greet = 'echo \"Hello $1\"'",
      "export def main() {",
      '  greet("world")',
      "}",
    ]);
    buildScripts(join(root, "m.jh"), join(root, "out"));
  });
});

// ---------------------------------------------------------------------------
// Invalid: bare $name interpolation (must use ${name})
// ---------------------------------------------------------------------------

test("reject bare $name in log message", () => {
  withTempDir("jaiph-str-bad-bare-name-log-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  log "value is $x"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*bare interpolation.*\$\{x\}/,
    );
  });
});

test("reject bare $name in prompt", () => {
  withTempDir("jaiph-str-bad-bare-name-prompt-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  prompt "hello $user"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*bare interpolation.*\$\{user\}/,
    );
  });
});

test("reject bare $1 in log message", () => {
  withTempDir("jaiph-str-bad-bare-1-log-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  log "arg: $1"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*bare interpolation.*\$\{arg1\}/,
    );
  });
});

test("reject braced numeric ${1} in log message", () => {
  withTempDir("jaiph-str-bad-braced-1-log-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  log "arg: ${1}"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*invalid interpolation/,
    );
  });
});

test("reject bare $name in fail message", () => {
  withTempDir("jaiph-str-bad-bare-fail-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  fail "error: $reason"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*bare interpolation.*\$\{reason\}/,
    );
  });
});

test("reject bare $name in return string", () => {
  withTempDir("jaiph-str-bad-bare-return-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  return "$result"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*bare interpolation.*\$\{result\}/,
    );
  });
});

// ---------------------------------------------------------------------------
// Invalid: ${var:-fallback} shell fallback syntax
// ---------------------------------------------------------------------------

test("reject ${var:-fallback} in log message", () => {
  withTempDir("jaiph-str-bad-fallback-log-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  log "${name:-anonymous}"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*invalid interpolation/,
    );
  });
});

test("reject ${var:-fallback} in fail message", () => {
  withTempDir("jaiph-str-bad-fallback-fail-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  fail "${name:-unknown}"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*invalid interpolation/,
    );
  });
});

test("reject ${var:-fallback} in prompt string", () => {
  withTempDir("jaiph-str-bad-fallback-prompt-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  prompt "Hello ${user:-default}"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*invalid interpolation/,
    );
  });
});

test("reject ${var:-fallback} in const RHS expression", () => {
  withTempDir("jaiph-str-bad-fallback-const-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  const x = ${name:-default}',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /shell fallback syntax/,
    );
  });
});

test("reject ${var:+alt} shell expansion in log", () => {
  withTempDir("jaiph-str-bad-alt-log-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  log "${debug:+verbose mode}"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*invalid interpolation/,
    );
  });
});

// ---------------------------------------------------------------------------
// Invalid: $(...) command substitution in orchestration strings
// ---------------------------------------------------------------------------

test("reject $(...) in log message", () => {
  withTempDir("jaiph-str-bad-cmdsub-log-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  log "host is $(uname)"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*log cannot contain command substitution/,
    );
  });
});

test("reject $(...) in logerr message", () => {
  withTempDir("jaiph-str-bad-cmdsub-logerr-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  logerr "host is $(uname)"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*logerr cannot contain command substitution/,
    );
  });
});

// ---------------------------------------------------------------------------
// Rule context: same validations apply
// ---------------------------------------------------------------------------

test("reject ${var:-fallback} in rule log", () => {
  withTempDir("jaiph-str-bad-fallback-rule-", (root) => {
    writeJh(root, "m.jh", [
      "script noop = 'true'",
      "def check() {",
      '  log "${x:-fallback}"',
      "}",
      "export def main() {",
      "  check()",
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*invalid interpolation/,
    );
  });
});

// ---------------------------------------------------------------------------
// Inline capture interpolation: ${ref} / ${ref}
// ---------------------------------------------------------------------------

test("valid: ${ref} inline capture in log", () => {
  withTempDir("jaiph-str-ic-run-", (root) => {
    writeJh(root, "m.jh", [
      "script greet = 'echo \"hello\"'",
      "export def main() {",
      '  log "got: ${greet()}"',
      "}",
    ]);
    buildScripts(join(root, "m.jh"), join(root, "out"));
  });
});

test("valid: ${ref} inline capture in log", () => {
  withTempDir("jaiph-str-ic-ensure-", (root) => {
    writeJh(root, "m.jh", [
      "def check() {",
      '  return "ok"',
      "}",
      "export def main() {",
      '  log "status: ${check()}"',
      "}",
    ]);
    buildScripts(join(root, "m.jh"), join(root, "out"));
  });
});

test("valid: ${ref args} inline capture with args", () => {
  withTempDir("jaiph-str-ic-run-args-", (root) => {
    writeJh(root, "m.jh", [
      "script greet = 'echo \"hello $1\"'",
      "export def main() {",
      '  log "got: ${greet(world)}"',
      "}",
    ]);
    buildScripts(join(root, "m.jh"), join(root, "out"));
  });
});

test("valid: ${ref} inline capture in return", () => {
  withTempDir("jaiph-str-ic-return-", (root) => {
    writeJh(root, "m.jh", [
      "script greet = 'echo \"hello\"'",
      "def helper() {",
      '  return "${greet()}"',
      "}",
      "export def main() {",
      "  helper()",
      "}",
    ]);
    buildScripts(join(root, "m.jh"), join(root, "out"));
  });
});

test("valid: ${ref} inline capture in rule log", () => {
  withTempDir("jaiph-str-ic-rule-", (root) => {
    writeJh(root, "m.jh", [
      "script greet = 'echo \"hello\"'",
      "def check() {",
      '  log "got: ${greet()}"',
      "}",
      "export def main() {",
      "  check()",
      "}",
    ]);
    buildScripts(join(root, "m.jh"), join(root, "out"));
  });
});

test("rejected: nested inline capture ${... ${...}}", () => {
  withTempDir("jaiph-str-ic-nested-", (root) => {
    writeJh(root, "m.jh", [
      "script foo = 'echo \"a\"'",
      "script bar = 'echo \"b\"'",
      "export def main() {",
      '  log "got: ${foo(${bar()})}"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*invalid inline call reference/,
    );
  });
});

test("rejected: ${invalid-ref} in log", () => {
  withTempDir("jaiph-str-ic-bad-ref-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  log "got: ${a.b.c()}"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_PARSE.*invalid inline call reference/,
    );
  });
});

test("rejected: ${ref} with unknown ref in workflow", () => {
  withTempDir("jaiph-str-ic-unknown-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  log "got: ${nonexistent()}"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /E_VALIDATE/,
    );
  });
});

test("extractInlineCaptures extracts call refs with typed Arg[]", () => {
  const { extractInlineCaptures } = require("./validate-string");
  const result = extractInlineCaptures('prefix ${greet(world)} middle ${check()} suffix');
  assert.deepEqual(result, [
    { ref: "greet", args: [{ kind: "var", name: "world" }] },
    { ref: "check", args: undefined },
  ]);
});

test("extractInlineCaptures returns empty for plain string", () => {
  const { extractInlineCaptures } = require("./validate-string");
  const result = extractInlineCaptures('hello ${name} world');
  assert.deepEqual(result, []);
});

// ---------------------------------------------------------------------------
// extractDotFieldRefs
// ---------------------------------------------------------------------------

test("extractDotFieldRefs extracts single dot-notation ref", () => {
  const { extractDotFieldRefs } = require("./validate-string");
  const result = extractDotFieldRefs('hello ${response.message} world');
  assert.deepEqual(result, [{ path: "response.message" }]);
});

test("extractDotFieldRefs extracts multiple dot-notation refs", () => {
  const { extractDotFieldRefs } = require("./validate-string");
  const result = extractDotFieldRefs('${a.x} and ${b.y}');
  assert.deepEqual(result, [{ path: "a.x" }, { path: "b.y" }]);
});

test("extractDotFieldRefs extracts deep dot-notation refs", () => {
  const { extractDotFieldRefs } = require("./validate-string");
  const result = extractDotFieldRefs('${r.a.b.c}');
  assert.deepEqual(result, [{ path: "r.a.b.c" }]);
});

test("extractDotFieldRefs extracts indexed and length refs", () => {
  const { extractDotFieldRefs } = require("./validate-string");
  const result = extractDotFieldRefs('${xs[0]} ${r.rows[2].cell} ${xs.length}');
  assert.deepEqual(result, [{ path: "xs[0]" }, { path: "r.rows[2].cell" }, { path: "xs.length" }]);
});

test("extractDotFieldRefs returns empty for plain ${var}", () => {
  const { extractDotFieldRefs } = require("./validate-string");
  const result = extractDotFieldRefs('hello ${name} world');
  assert.deepEqual(result, []);
});

test("extractDotFieldRefs ignores underscore-style ${var_field}", () => {
  const { extractDotFieldRefs } = require("./validate-string");
  const result = extractDotFieldRefs('${response_message}');
  assert.deepEqual(result, []);
});

test("valid: ${response.field} dot notation in log compiles", () => {
  withTempDir("jaiph-str-dot-ok-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  const result = prompt "Analyse" returns "{ type: string, risk: string }"',
      '  log "type is ${result.type}"',
      "}",
    ]);
    buildScripts(join(root, "m.jh"), join(root, "out"));
  });
});

test("invalid: ${x.field} where x has no schema fails at compile time", () => {
  withTempDir("jaiph-str-dot-noscema-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  log "value ${x.field}"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /not a typed prompt capture/,
    );
  });
});

test("invalid: ${undeclared} in log rejected with strict scope error", () => {
  withTempDir("jaiph-str-unknown-interp-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  log "value is ${ghost}"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      (err: Error) => {
        assert.match(err.message, /unknown identifier "ghost" in log/);
        assert.match(err.message, /declare it with `const`, use a capture, or add a def parameter/);
        // Must not suggest ${ghost} as a workaround (it is already the ${} form and still rejected)
        assert.doesNotMatch(err.message, /explicit interpolation/);
        return true;
      },
    );
  });
});

test("invalid: ${result.bogus} where bogus is not in schema fails at compile time", () => {
  withTempDir("jaiph-str-dot-badfield-", (root) => {
    writeJh(root, "m.jh", [
      "export def main() {",
      '  const result = prompt "Analyse" returns "{ type: string, risk: string }"',
      '  log "bad field ${result.bogus}"',
      "}",
    ]);
    assert.throws(
      () => buildScripts(join(root, "m.jh"), join(root, "out")),
      /field "bogus" is not defined on the record type/,
    );
  });
});
