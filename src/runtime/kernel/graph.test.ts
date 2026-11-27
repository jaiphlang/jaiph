import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRuntimeGraph, resolveScriptRef, resolveDefRef } from "./graph";

function write(filePath: string, content: string): void {
  writeFileSync(filePath, content, "utf8");
}

test("buildRuntimeGraph loads entry module and imports", () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-graph-"));
  try {
    const main = join(dir, "main.jh");
    const lib = join(dir, "lib.jh");
    write(
      lib,
      `export def check() {
  log "ok"
}
export script helper = 'echo hi'
export def inner() {
  log "ok"
}`,
    );
    write(
      main,
      `import "./lib.jh" as lib
export def main() {
  lib.inner()
}`,
    );
    const g = buildRuntimeGraph(main);
    assert.equal(g.modules.size, 2);
    assert.ok(g.modules.has(main));
    assert.ok(g.modules.has(lib));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lookup helpers resolve local and imported symbols", () => {
  const dir = mkdtempSync(join(tmpdir(), "jaiph-graph-lookup-"));
  try {
    const main = join(dir, "main.jh");
    const lib = join(dir, "lib.jh");
    write(
      lib,
      `export def check() {
  log "ok"
}
export script helper = 'echo hi'
export def inner() {
  log "ok"
}`,
    );
    write(
      main,
      `import "./lib.jh" as lib
def local_check() {
  log "local"
}
script local_script = 'echo local'
export def main() {
  lib.inner()
}`,
    );
    const g = buildRuntimeGraph(main);
    const localWf = resolveDefRef(g, main, { value: "main", loc: { line: 1, col: 1 } })?.def ?? null;
    assert.equal(localWf?.name, "main");
    const importedWf = resolveDefRef(g, main, { value: "lib.inner", loc: { line: 1, col: 1 } })?.def ?? null;
    assert.equal(importedWf?.name, "inner");
    const localHelper = resolveDefRef(g, main, { value: "local_check", loc: { line: 1, col: 1 } })?.def ?? null;
    assert.equal(localHelper?.name, "local_check");
    const importedHelper = resolveDefRef(g, main, { value: "lib.check", loc: { line: 1, col: 1 } })?.def ?? null;
    assert.equal(importedHelper?.name, "check");
    assert.equal(resolveScriptRef(g, main, "local_script")?.script.name, "local_script");
    assert.equal(resolveScriptRef(g, main, "lib.helper")?.script.name, "helper");
    assert.equal(resolveDefRef(g, main, { value: "lib.missing", loc: { line: 1, col: 1 } })?.def ?? null, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
