import test from "node:test";
import assert from "node:assert/strict";
import { interpolate, interpolateDefMetadata } from "./config";

test("interpolate substitutes ${var} from the vars map", () => {
  assert.equal(interpolate("hello ${name}", new Map([["name", "world"]])), "hello world");
});

test("interpolate falls back to env when var is absent", () => {
  assert.equal(interpolate("home=${HOME}", new Map(), { HOME: "/tmp" }), "home=/tmp");
});

test("interpolate yields empty string for unknown reference", () => {
  assert.equal(interpolate("[${missing}]", new Map()), "[]");
});

test("interpolate resolves ${var.field} from JSON-encoded values", () => {
  const vars = new Map([["user", JSON.stringify({ name: "Adam", age: 30 })]]);
  assert.equal(interpolate("hi ${user.name}, age ${user.age}", vars), "hi Adam, age 30");
});

test("interpolate passes substituted values through quoteValue", () => {
  const vars = new Map([["x", "a b"]]);
  assert.equal(interpolate("${x}", vars, undefined, (s) => `'${s}'`), "'a b'");
});

test("interpolate yields empty string for an unbound declared parameter, never the env value", () => {
  // `LANG` is a declared parameter of the scope but unbound (an absent optional),
  // so it must resolve to "" and never fall through to the runner's env.
  const declared = ["LANG"];
  assert.equal(interpolate("[${LANG}]", new Map(), { LANG: "en_US" }, undefined, undefined, undefined, declared), "[]");
  // A bound parameter is still used, and a non-parameter name still reads the env.
  assert.equal(interpolate("[${LANG}]", new Map([["LANG", "ja_JP"]]), { LANG: "en_US" }, undefined, undefined, undefined, declared), "[ja_JP]");
  assert.equal(interpolate("[${HOME}]", new Map(), { HOME: "/tmp" }, undefined, undefined, undefined, declared), "[/tmp]");
});

test("a config ?? number literal default prints canonical JSON text", () => {
  const out = interpolateDefMetadata({ agent: { model: "m-${p ?? 1.50}-${q ?? 3.0}-${r ?? true}" } }, new Map(), {}, () => undefined);
  assert.equal(out.agent?.model, "m-1.5-3-true");
});
