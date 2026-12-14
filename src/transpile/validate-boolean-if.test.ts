// Validator behaviour for `true` / `false` in conditions: the subject of
// `== true` / `!= false` (in `if`, `else if`, a comprehension filter) and of a
// `match` with `true` / `false` arms must be statically `boolean`; a string literal
// against a `boolean` subject is rejected with a `== true` hint; an optional
// boolean needs `??`. Untyped (string) subjects keep comparing with strings.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadModuleGraph } from "./module-graph";
import { collectDiagnostics } from "./validate";

function diagnose(src: string): { code: string; message: string }[] {
  const root = mkdtempSync(join(tmpdir(), "jaiph-boolif-val-"));
  try {
    writeFileSync(join(root, "flow.jh"), src);
    const graph = loadModuleGraph(join(root, "flow.jh"));
    return collectDiagnostics(graph).errors.map((e) => ({ code: e.code, message: e.message }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const TYPES = "type R = { id: string, ok: boolean, n: number, maybe: boolean? }";

function def(body: string[]): string {
  return [TYPES, "export def main(r: R, s: string, xs: [R], flags: [boolean]) {", ...body.map((l) => `  ${l}`), "}"].join("\n");
}

function ifBlock(cond: string): string[] {
  return [`if ${cond} {`, '  log "x"', "}"];
}

function oneError(body: string[], re: RegExp): void {
  const errs = diagnose(def(body));
  assert.equal(errs.length, 1, JSON.stringify(errs));
  assert.equal(errs[0]!.code, "E_VALIDATE");
  assert.match(errs[0]!.message, re);
}

test("valid boolean forms produce no diagnostics", () => {
  const body = [
    ...ifBlock("r.ok == true"),
    ...ifBlock("r.ok != false"),
    'if r.id == "a" {',
    '  log "a"',
    "} else if r.ok == false {",
    '  log "b"',
    "}",
    ...ifBlock("r.maybe ?? false == true"),
    "const ids = [x.id for x in xs if x.ok == true]",
    "const t = [f for f in flags if f != false]",
    'const m = match r.ok { true => "T", false => "F", _ => "?" }',
    'const m2 = match r.maybe ?? false { true => "T", _ => "F" }',
    "for f in flags {",
    ...ifBlock("f == true").map((l) => `  ${l}`),
    "}",
    // An untyped (string) subject keeps comparing with string literals.
    ...ifBlock('s == "true"'),
    'const m3 = match s { "true" => "T", _ => "F" }',
  ];
  assert.deepEqual(diagnose(def(body)), []);
});

test("a string literal against a boolean subject is E_VALIDATE with a `== true` hint", () => {
  oneError(ifBlock('r.ok == "true"'), /"r\.ok" is a boolean; compare it with true or false, not a string: r\.ok == true/);
  oneError(ifBlock('r.ok != "false"'), /"r\.ok" is a boolean; .*r\.ok == true/);
});

test("a string literal against a boolean subject in `else if` is E_VALIDATE", () => {
  oneError(['if r.id == "a" {', '  log "a"', '} else if r.ok == "true" {', '  log "b"', "}"], /"r\.ok" is a boolean/);
});

test("a string literal against a boolean subject in a filter is E_VALIDATE", () => {
  oneError(['const ids = [x.id for x in xs if x.ok == "true"]'], /"x\.ok" is a boolean; .*x\.ok == true/);
});

test("a string-literal arm on a boolean match subject is E_VALIDATE with the same hint", () => {
  oneError(['const m = match r.ok { "true" => "T", _ => "?" }'], /"r\.ok" is a boolean; compare it with true or false, not a string: r\.ok == true/);
});

test("`true` on a string subject is E_VALIDATE naming the type", () => {
  oneError(ifBlock("r.id == true"), /"r\.id" is a string; == true compares booleans/);
  oneError(ifBlock("s != false"), /"s" is a string; != false compares booleans/);
});

test("`true` on a number subject is E_VALIDATE naming the type", () => {
  oneError(ifBlock("r.n == true"), /"r\.n" is a number; == true compares booleans/);
});

test("`true` on a string or number subject in `else if` and a filter is E_VALIDATE", () => {
  oneError(['if r.id == "a" {', '  log "a"', "} else if r.n == false {", '  log "b"', "}"], /"r\.n" is a number; == false compares booleans/);
  oneError(["const ids = [x.id for x in xs if x.id == true]"], /"x\.id" is a string; == true compares booleans/);
});

test("`true` / `false` arms on a string or number subject are E_VALIDATE", () => {
  oneError(['const m = match r.id { true => "T", _ => "?" }'], /"r\.id" is a string; true \/ false arms match a boolean/);
  oneError(['const m = match r.n { false => "F", _ => "?" }'], /"r\.n" is a number; true \/ false arms match a boolean/);
  oneError(['const m = match s { "x" | true => "T", _ => "?" }'], /"s" is a string; true \/ false arms match a boolean/);
});

test("a bare optional boolean needs `??`", () => {
  oneError(ifBlock("r.maybe == true"), /"r\.maybe" is optional; write r\.maybe \?\? <default>/);
  oneError(["const ids = [x.id for x in xs if x.maybe == true]"], /"x\.maybe" is optional/);
  oneError(['const m = match r.maybe { true => "T", _ => "?" }'], /"r\.maybe" is optional/);
});
