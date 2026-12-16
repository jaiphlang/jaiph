// Parser behaviour for compound conditions in `if` / `else if` / comprehension
// filters: call subjects (local, `alias.name`), a call on the right of an ordering
// operator, `&&` / `||` precedence, parentheses, `!( … )`, `!` without parentheses,
// the bare-boolean hint, and `??` after a call.

import test from "node:test";
import assert from "node:assert/strict";
import { parsejaiph } from "../parser";
import type { CondCompare, Condition, Expr, StepDef } from "../types";

function firstStep(body: string[]): StepDef {
  const src = ["export def main(r, f, a, b, c) {", ...body.map((l) => `  ${l}`), "}"].join("\n");
  return parsejaiph(src, "test.jh").defs[0]!.steps[0]!;
}

function ifCond(cond: string): Condition {
  const s = firstStep([`if ${cond} {`, '  log "x"', "}"]);
  assert.equal(s.type, "if");
  return (s as Extract<StepDef, { type: "if" }>).cond;
}

function parseErr(cond: string): string {
  try {
    firstStep([`if ${cond} {`, '  log "x"', "}"]);
  } catch (e) {
    return (e as Error).message;
  }
  return "";
}

/** A compact shape: `a`, `(x && y)`, `(x || y)`, `!(x)`, `[x]` for a group. */
function shape(c: Condition): string {
  if (!("kind" in c)) return c.subject;
  if (c.kind === "and") return `(${shape(c.left)} && ${shape(c.right)})`;
  if (c.kind === "or") return `(${shape(c.left)} || ${shape(c.right)})`;
  if (c.kind === "not") return `!(${shape(c.cond)})`;
  return `[${shape(c.cond)}]`;
}

test("a call subject parses with its callee, arguments, and text", () => {
  const c = ifCond("is_src(f) == true") as CondCompare;
  assert.equal(c.subject, "is_src(f)");
  assert.equal(c.call?.callee.value, "is_src");
  assert.deepEqual(c.call?.args, [{ kind: "var", name: "f" }]);
  assert.equal(c.call?.text, "is_src(f)");
  assert.deepEqual(c.operand, { kind: "boolean", value: true });
});

test("an imported alias.name call with literal arguments is a call subject", () => {
  const c = ifCond('lib.kind(f, "x") == "src"') as CondCompare;
  assert.equal(c.call?.callee.value, "lib.kind");
  assert.deepEqual(c.call?.args, [{ kind: "var", name: "f" }, { kind: "literal", raw: '"x"' }]);
});

test("a call with no arguments is a call subject", () => {
  const c = ifCond("count() > 3") as CondCompare;
  assert.equal(c.call?.callee.value, "count");
  assert.equal(c.call?.args, undefined);
  assert.deepEqual(c.operand, { kind: "number", raw: "3" });
});

test("`xs.join(sep)` stays a field-path subject, not a call", () => {
  const c = ifCond('r.tags.join(",") == "a,b"') as CondCompare;
  assert.equal(c.call, undefined);
  assert.equal(c.subject, 'r.tags.join(",")');
});

test("a call on the right of an ordering operator is a number_call operand", () => {
  const c = ifCond("r.n < limit(r)") as CondCompare;
  assert.equal(c.subject, "r.n");
  assert.equal(c.operand.kind, "number_call");
  if (c.operand.kind !== "number_call") return;
  assert.equal(c.operand.call.callee.value, "limit");
  assert.equal(c.operand.call.text, "limit(r)");
});

test("`?? <default>` after a call coalesces the call result", () => {
  const c = ifCond('pick(r) ?? "none" == "a"') as CondCompare;
  assert.equal(c.call?.callee.value, "pick");
  assert.deepEqual(c.coalesce?.default, { kind: "literal", raw: '"none"' });
  assert.equal(c.operator, "==");
});

test("`&&` binds tighter than `||`: a || b && c groups as a || (b && c)", () => {
  assert.equal(shape(ifCond('a == "1" || b == "2" && c == "3"')), "(a || (b && c))");
  assert.equal(shape(ifCond('a == "1" && b == "2" || c == "3"')), "((a && b) || c)");
});

test("`&&` and `||` are left-associative", () => {
  assert.equal(shape(ifCond('a == "1" && b == "2" && c == "3"')), "((a && b) && c)");
  assert.equal(shape(ifCond('a == "1" || b == "2" || c == "3"')), "((a || b) || c)");
});

test("parentheses group sub-conditions to any depth and are kept", () => {
  assert.equal(shape(ifCond('(a == "1" || b == "2") && is_src(f) == true')), "([(a || b)] && is_src(f))");
  assert.equal(shape(ifCond('((a == "1"))')), "[[a]]");
  assert.equal(shape(ifCond('(a == "1" && (b == "2" || (c == "3")))')), "[(a && [(b || [c])])]");
});

test("`!( … )` negates a parenthesized group", () => {
  assert.equal(shape(ifCond('!(a == "x" || b == "y")')), "!((a || b))");
  assert.equal(shape(ifCond('!(a == "x") && !(is_src(f) == true)')), "(!(a) && !(is_src(f)))");
});

test("`!` before a bare comparison is E_PARSE with a parentheses hint", () => {
  assert.match(parseErr('!a == "x"'), /E_PARSE "!" negates a parenthesized group only: write !\(<condition>\)/);
  assert.match(parseErr('a == "x" && !is_src(f) == true'), /E_PARSE "!" negates a parenthesized group only/);
});

test("`!=` is unchanged", () => {
  const c = ifCond('a != "x"') as CondCompare;
  assert.equal(c.operator, "!=");
});

test("a bare boolean is E_PARSE with the `== true` hint, for a field and a call", () => {
  assert.match(parseErr("r.ok"), /E_PARSE if needs a comparison: if r\.ok == true \{ … \}/);
  assert.match(parseErr("is_src(f)"), /E_PARSE if needs a comparison: if is_src\(f\) == true \{ … \}/);
  assert.match(parseErr('a == "x" && r.ok'), /E_PARSE if needs a comparison: if r\.ok == true/);
  assert.match(parseErr('(r.ok) || a == "x"'), /E_PARSE if needs a comparison: if r\.ok == true/);
});

test("a bare coalesced boolean is E_PARSE with the `== true` hint, keeping its default", () => {
  assert.match(parseErr("r.done ?? false"), /E_PARSE if needs a comparison: if r\.done \?\? false == true \{ … \}/);
  assert.match(parseErr('a == "x" || is_src(f) ?? false'), /E_PARSE if needs a comparison: if is_src\(f\) \?\? false == true/);
  assert.throws(
    () => firstStep(["const out = [x for x in r.files if x.ok ?? true]"]),
    /E_PARSE if needs a comparison: if x\.ok \?\? true == true/,
  );
});

test("an unclosed group or a dangling operator is E_PARSE", () => {
  assert.match(parseErr('(a == "x"'), /E_PARSE invalid if syntax/);
  assert.match(parseErr('a == "x" &&'), /E_PARSE invalid if syntax/);
  // The generic message describes the compound grammar, not the old single `<identifier>` form.
  assert.match(
    parseErr('(a == "x"'),
    /expected: if <subject> <op> <operand> \{ \.\.\. \} where subject is a name, field path, or call, .*join comparisons with && or \|\|, group them with \( \.\.\. \), negate a group with !\( \.\.\. \)$/,
  );
});

test("operand pairing is still checked inside a compound condition", () => {
  assert.match(parseErr('a == "x" && b < "y"'), /operator "<" requires a number operand/);
});

test("`else if` accepts the compound grammar", () => {
  const s = firstStep(['if a == "x" {', '  log "a"', '} else if is_src(f) == true || !(b == "y") {', '  log "b"', "}"]);
  const nested = (s as Extract<StepDef, { type: "if" }>).elseBody![0] as Extract<StepDef, { type: "if" }>;
  assert.equal(shape(nested.cond), "(is_src(f) || !(b))");
});

test("a comprehension filter accepts `&&` with the loop variable on both sides and a call", () => {
  const s = firstStep(['const out = [x.path for x in r.files if is_src(x) == true && x.kind != "doc"]']);
  const v = (s as Extract<StepDef, { type: "const" }>).value as Extract<Expr, { kind: "comprehension" }>;
  assert.equal(v.kind, "comprehension");
  assert.equal(shape(v.filter!), "(is_src(x) && x.kind)");
  const left = (v.filter as Extract<Condition, { kind: "and" }>).left as CondCompare;
  assert.deepEqual(left.call?.args, [{ kind: "var", name: "x" }]);
});

test("a comprehension filter accepts parentheses and `!( … )`", () => {
  const s = firstStep(['const out = [x for x in r.ids if !(x == "a" || x == "b")]']);
  const v = (s as Extract<StepDef, { type: "const" }>).value as Extract<Expr, { kind: "comprehension" }>;
  assert.equal(shape(v.filter!), "!((x || x))");
});

test("a bare boolean in a comprehension filter is E_PARSE with the `== true` hint", () => {
  assert.throws(
    () => firstStep(["const out = [x for x in r.files if is_src(x)]"]),
    /E_PARSE if needs a comparison: if is_src\(x\) == true/,
  );
});
