// `jaiph format` round-trips every compound-condition form: call subjects (local,
// `alias.name`, no-arg), a call on the right of an ordering operator, `?? <default>`
// after a call, `&&` / `||`, nested parentheses, `!( … )`, `else if`, and a
// comprehension filter. Spacing is canonical: one space around `&&` / `||`, none
// inside parentheses or after `!`, call arguments as in a call statement.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parsejaiphWithTrivia } from "../parser";
import { emitModule } from "./emit";

function format(source: string): string {
  const { ast, trivia } = parsejaiphWithTrivia(source, "test.jh");
  return emitModule(ast, trivia);
}

function program(lines: string[]): string {
  return ['import "lib.jh" as lib', "", "export def main(a, b, f, r) {", ...lines.map((l) => `  ${l}`), "}", ""].join("\n");
}

function ifProgram(cond: string): string {
  return program([`if ${cond} {`, '  log "x"', "}"]);
}

describe("emitModule: compound conditions", () => {
  const canonical = [
    "is_src(f) == true",
    'lib.kind(f, "x") == "src"',
    "count() > 3",
    "r.n < limit(r)",
    'pick(r) ?? "none" == "a"',
    'a == "x" && b == "y"',
    'a == "x" || b == "y" && is_src(f) == true',
    '(a == "x" || b == "y") && is_src(f) == true',
    '((a == "x"))',
    '!(a == "x" || b == "y")',
    '!(a == "x") && !(is_src(f) != false)',
    '(a == "1" && (b == "2" || !(r.n >= 0.5)))',
    "r.path =~ /\\.ts$/ || r.path !~ /x/",
  ];
  for (const cond of canonical) {
    it(`round-trips: if ${cond}`, () => {
      const src = ifProgram(cond);
      assert.equal(format(src), src);
      assert.equal(format(format(src)), src);
    });
  }

  it("round-trips an `else if` arm with a compound condition", () => {
    const src = program([
      'if a == "x" {',
      '  log "a"',
      '} else if is_src(f) == true || !(b == "y") {',
      '  log "b"',
      "} else {",
      '  log "c"',
      "}",
    ]);
    assert.equal(format(src), src);
  });

  it("round-trips a comprehension filter with &&, a call, and !( … )", () => {
    const src = program([
      'const out = [x.path for x in r.files if is_src(x) == true && !(x.kind == "doc" || x.n < limit(x))]',
      'log "${out.join(",")}"',
    ]);
    assert.equal(format(src), src);
  });

  it("normalises spacing around && / ||, inside parentheses, after !, and in call arguments", () => {
    const messy = ifProgram('( a == "x"||b == "y" )&&is_src( f ) == true   &&  ! ( r.n < limit( r ) )');
    const clean = ifProgram('(a == "x" || b == "y") && is_src(f) == true && !(r.n < limit(r))');
    assert.equal(format(messy), clean);
  });
});
