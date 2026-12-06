// `\$` is the escape for a literal `$`: the runtime decodes it to `$` after
// resolving references, so `\${HOME}` prints `${HOME}`, `\$5` prints `$5`, and
// `\$(date)` prints `$(date)`, while a real `${n}` beside an escape still
// resolves. A bash script body keeps its own `$var` / `${arr[0]}` / `${v:-d}`
// syntax (scripts are not covered by the interpolation rule). The pure decode is
// unit-tested on `interpolate`; the two spawn tests confirm the end-to-end run.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { interpolate } from "../../config";

function runRaw(src: string): { status: number | null; out: string } {
  const root = mkdtempSync(join(tmpdir(), "jaiph-interp-esc-"));
  const file = join(root, "m.jh");
  writeFileSync(file, src);
  const cli = resolve(__dirname, "../../cli.js");
  try {
    const res = spawnSync(process.execPath, [cli, "run", "--raw", file], { cwd: root, encoding: "utf8" });
    return { status: res.status, out: `${res.stdout}${res.stderr}` };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("interpolate: decodes \\$ to a literal $ after resolving references", () => {
  const vars = new Map([["n", "42"]]);
  assert.equal(interpolate("\\${HOME}", vars, {}), "${HOME}");
  assert.equal(interpolate("cost \\$5", vars, {}), "cost $5");
  assert.equal(interpolate("\\$(date)", vars, {}), "$(date)");
  // An escape next to a real reference: the ref resolves, the escape decodes.
  assert.equal(interpolate("\\$ then ${n}", vars, {}), "$ then 42");
});

test("interpolate: an unresolved ${…} reaching the runtime is an error", () => {
  assert.throws(() => interpolate("${ bad }", new Map(), {}), /unresolved interpolation/);
});

test("run: \\$ in a log string prints a literal $", () => {
  const { status, out } = runRaw('export def main() {\n  log "cost \\$5 and \\${HOME} and \\$(date)"\n}\n');
  assert.equal(status, 0);
  assert.match(out, /cost \$5 and \$\{HOME\} and \$\(date\)/);
});

test("run: a bash script body keeps $var, ${arr[0]}, and ${v:-d}", () => {
  const { status, out } = runRaw(
    [
      "script sh = '''",
      "arr=(alpha beta gamma)",
      'echo "${arr[0]} and ${missing:-fallback}"',
      "'''",
      "export def main() {",
      "  const first = sh()",
      '  log "got=${first}"',
      "}",
      "",
    ].join("\n"),
  );
  assert.equal(status, 0);
  assert.match(out, /got=alpha and fallback/);
});
