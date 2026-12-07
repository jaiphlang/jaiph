import test from "node:test";
import assert from "node:assert/strict";
import { validateInterpolation } from "./interpolation-check";

const FILE = "m.jh";

function throwsAt(content: string, line: number, col: number, pattern: RegExp): void {
  assert.throws(
    () => validateInterpolation(content, FILE, 1, 1, "log"),
    (err: Error) => {
      assert.match(err.message, pattern);
      assert.match(err.message, new RegExp(`:${line}:${col} `));
      return true;
    },
  );
}

test("accepts canonical ${name} and ${name.field} interpolation", () => {
  assert.doesNotThrow(() => validateInterpolation("hello ${name} and ${r.field}", FILE, 1, 1, "log"));
});

test("accepts the inline managed call ${ref(args)}", () => {
  assert.doesNotThrow(() => validateInterpolation("x ${greet(world)} y", FILE, 1, 1, "log"));
});

test("accepts a bare $ before a space or non-name", () => {
  assert.doesNotThrow(() => validateInterpolation("cost is $ later", FILE, 1, 1, "log"));
});

test("accepts an escaped \\${HOME}", () => {
  assert.doesNotThrow(() => validateInterpolation("home \\${HOME} path", FILE, 1, 1, "log"));
});

test("rejects whitespace inside the braces", () => {
  // `a${ r.n }b` → the `${` is at content offset 1 → column 1 + 1 = 2.
  throwsAt("a${ r.n }b", 1, 2, /invalid interpolation "\$\{ r\.n \}"; write \\\$\{ for a literal \$\{/);
});

test("rejects an operator inside the braces", () => {
  throwsAt("${r.n-x}", 1, 1, /invalid interpolation/);
});

test("rejects an empty ${}", () => {
  throwsAt("${}", 1, 1, /invalid interpolation "\$\{\}"/);
});

test("rejects a trailing dot", () => {
  throwsAt("${r.}", 1, 1, /invalid interpolation/);
});

test("rejects a missing closing brace", () => {
  throwsAt("${r.n", 1, 1, /invalid interpolation "\$\{r\.n"/);
});

test("rejects a space before the index bracket", () => {
  throwsAt("${r.list [0]}", 1, 1, /invalid interpolation/);
});

test("accepts indexing and length in interpolation", () => {
  assert.doesNotThrow(() => validateInterpolation("v=${r.list[0]} ${m[0][1]} ${xs.length}", FILE, 1, 1, "log"));
});

test("rejects bare $name with the escape hint", () => {
  throwsAt("hi $name", 1, 4, /cannot use bare interpolation; use \$\{name\} instead of \$name, or \\\$ for a literal \$/);
});

test("rejects bare $N positional", () => {
  throwsAt("arg $5", 1, 5, /cannot use bare interpolation; use \$\{arg5\} instead of \$5/);
});

test("rejects command substitution with the escape hint", () => {
  throwsAt("out $(whoami)", 1, 5, /command substitution .*use a script instead, or \\\$ for a literal \$/);
});

test("maps the column across newlines in a \"\"\" body", () => {
  // content line 2 holds `v=${r.n-x}`; `${` at column 3 of source body line (1 + 1).
  assert.throws(
    () => validateInterpolation("first\nv=${r.n-x}", FILE, 1, 1, "prompt"),
    (err: Error) => {
      assert.match(err.message, /:2:3 /);
      assert.match(err.message, /invalid interpolation/);
      return true;
    },
  );
});

// -- Optional-value coalesce interpolation `${path ?? default}` (rule 7) --------

test("accepts ${name ?? \"default\"} and ${name ?? \"\"}", () => {
  assert.doesNotThrow(() => validateInterpolation('hi ${r.name ?? "anon"}', FILE, 1, 1, "log"));
  assert.doesNotThrow(() => validateInterpolation('${name ?? ""}', FILE, 1, 1, "log"));
});

test("accepts a coalesce with a bare-name / number / boolean default", () => {
  assert.doesNotThrow(() => validateInterpolation("${r.name ?? fallback}", FILE, 1, 1, "log"));
  assert.doesNotThrow(() => validateInterpolation("${r.count ?? 0}", FILE, 1, 1, "log"));
  assert.doesNotThrow(() => validateInterpolation("${r.ok ?? true}", FILE, 1, 1, "log"));
});

test("a coalesce default string may contain an escaped \\\" and a } without ending the form", () => {
  assert.doesNotThrow(() => validateInterpolation('${r.name ?? "a\\"b"}', FILE, 1, 1, "log"));
  assert.doesNotThrow(() => validateInterpolation('${r.name ?? "a}b"}', FILE, 1, 1, "log"));
});

test("a coalesce default string keeps \\$ escapes working", () => {
  assert.doesNotThrow(() => validateInterpolation('${r.name ?? "cost \\$5"}', FILE, 1, 1, "log"));
});

test("a bare optional read without ?? is still a valid simple interpolation form (optionality is the validator's)", () => {
  // `${r.name}` parses fine here; the optional-use error is raised by the validator.
  assert.doesNotThrow(() => validateInterpolation("${r.name}", FILE, 1, 1, "log"));
});
