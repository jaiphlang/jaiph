// Runtime checker for typed prompts (returns '{ field: type }').
//
// The type grammar and its parser live in the shared leaf `src/prompt-schema.ts`
// (also used by the compiler). This file owns the runtime-only concerns:
// extracting a JSON object from the agent's raw text (`extractJson`), checking
// and canonicalising it against a type (`checkValue` / `canonicalJson`), and
// describing the shape to the agent (`describeSchema`).

import { parseReturnsSchema, type TypeExpr, type TypeField, type SchemaField } from "../../prompt-schema";
import type { TypeRef } from "../../types";
import { buildTypeWorld, expandErrorMessage, resolveReturnsRef, type TypeWorld } from "../../type-world";

export { buildTypeWorld, type TypeWorld };

/**
 * Resolve a prompt's `returns` to the schema fields the backend output is
 * checked against: parse a `"{ … }"` schema string, or expand a `returns
 * <TypeName>` reference against `modulePath`'s types in `world`. The compiler
 * already validated both, so a failure here is defensive.
 */
export function resolveReturnsSchema(
  returns: string | undefined,
  returnsRef: TypeRef | undefined,
  modulePath: string,
  world: TypeWorld,
): { ok: true; fields?: SchemaField[] } | { ok: false; error: string } {
  if (returns !== undefined) {
    const parsed = parseReturnsSchema(returns);
    return parsed.ok ? { ok: true, fields: parsed.fields } : { ok: false, error: parsed.message };
  }
  if (returnsRef !== undefined) {
    const res = resolveReturnsRef(returnsRef, modulePath, world);
    if (!res.ok) return { ok: false, error: expandErrorMessage(res.error, returnsRef.name) };
    if (res.type.kind !== "record") return { ok: false, error: `returns type "${returnsRef.name}" is not a record` };
    return { ok: true, fields: res.type.fields };
  }
  return { ok: true, fields: undefined };
}

/** A checked, canonical value: a scalar, an array, or a record. */
export type RecordValue =
  | string
  | number
  | boolean
  | RecordValue[]
  | { [key: string]: RecordValue };

/**
 * Index just past the `}` that closes the `{` at `from`, ignoring braces inside
 * JSON string literals (`"…"` with backslash escapes); -1 if it never closes.
 */
function balancedObjectEnd(text: string, from: number): number {
  let depth = 0;
  let inString = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

/** Try to extract a JSON object from the raw prompt response using multiple strategies. */
export function extractJson(raw: string): { obj: Record<string, unknown>; source: string } | null {
  const lines = raw.split(/\n/).filter((l) => l.trim().length > 0);
  const lastLine = lines.length > 0 ? lines[lines.length - 1].trim() : "";
  const fence = "```";
  const fencedPattern = new RegExp(fence + "(?:json)?\\s*([\\s\\S]*?)" + fence, "gi");
  const fencedMatches = [...raw.matchAll(fencedPattern)];
  const fencedJson = fencedMatches.length > 0 ? String(fencedMatches[fencedMatches.length - 1][1] || "").trim() : "";
  const objectLine = [...lines].reverse().map((l) => l.trim()).find((l) => l.startsWith("{") && l.endsWith("}")) || "";
  const embeddedJson = (() => {
    for (const line of [...lines].reverse()) {
      const trimmed = line.trim();
      const startIdx = trimmed.indexOf("{");
      if (startIdx > 0) {
        const endIdx = trimmed.lastIndexOf("}");
        if (endIdx > startIdx) return trimmed.slice(startIdx, endIdx + 1);
      }
    }
    return "";
  })();
  // Scan lines from the end; on the first line holding a JSON object, take the
  // LONGEST object that parses. Prose before the answer can contain a small
  // parseable object (`{ }`, `{"a":1}`), and the answer itself can contain braces
  // inside string values, so: count braces outside JSON strings only, and prefer
  // the largest object on the line over the first one found.
  const balancedObject = (() => {
    for (const line of [...lines].reverse()) {
      const trimmed = line.trim();
      let best = "";
      for (let from = trimmed.indexOf("{"); from >= 0; from = trimmed.indexOf("{", from + 1)) {
        const end = balancedObjectEnd(trimmed, from);
        if (end < 0 || end - from <= best.length) continue;
        const slice = trimmed.slice(from, end);
        try {
          const o = JSON.parse(slice);
          if (typeof o === "object" && o !== null && !Array.isArray(o)) best = slice;
        } catch { /* not JSON; try the next "{" */ }
      }
      if (best) return best;
    }
    return "";
  })();

  const candidates = [balancedObject, lastLine, fencedJson, objectLine, embeddedJson]
    .filter((v, i, arr) => v.length > 0 && arr.indexOf(v) === i);

  let parseError: Error | null = null;
  for (const candidate of candidates) {
    try {
      const obj = JSON.parse(candidate) as unknown;
      if (typeof obj === "object" && obj !== null && !Array.isArray(obj)) {
        return { obj: obj as Record<string, unknown>, source: candidate };
      }
    } catch (e) {
      parseError = e as Error;
    }
  }

  if (parseError) {
    process.stderr.write(`jaiph: prompt returned invalid JSON (parse error): ${parseError.message}\n`);
    process.stderr.write(`Last line: ${lastLine.slice(0, 200)}${lastLine.length > 200 ? "..." : ""}\n`);
  } else {
    process.stderr.write("jaiph: prompt returned invalid JSON: root must be an object\n");
  }
  return null;
}

/** Name a JSON value's type the way the agent sees it (array/null distinguished). */
function typeName(v: unknown): string {
  if (Array.isArray(v)) return "array";
  if (v === null) return "null";
  return typeof v;
}

type CheckResult = { ok: true; value: RecordValue } | { ok: false; message: string };

/**
 * Check `v` against `type` at JSON path `path` ("" at the root), producing a
 * canonical `RecordValue` on success or one message naming the offending path,
 * the value, and (for enums) the allowed literals. Records and arrays recurse to
 * any depth; the path extends with `.field` and `[i]` (`changes[2].owner.name`).
 */
function checkAt(path: string, v: unknown, type: TypeExpr): CheckResult {
  if (type.kind === "scalar") {
    if (typeof v === type.type) return { ok: true, value: v as RecordValue };
    return { ok: false, message: `prompt response field "${path}" expected ${type.type}, got ${typeName(v)}` };
  }
  if (type.kind === "enum") {
    const allowed = type.values.map((x) => `"${x}"`).join(" | ");
    if (typeof v !== "string") {
      return { ok: false, message: `prompt response field "${path}" expected one of ${allowed}, got ${typeName(v)}` };
    }
    if (!type.values.includes(v)) {
      return { ok: false, message: `prompt response field "${path}" must be one of ${allowed}, got "${v}"` };
    }
    return { ok: true, value: v };
  }
  if (type.kind === "array") {
    if (!Array.isArray(v)) {
      return { ok: false, message: `prompt response field "${path}" expected an array, got ${typeName(v)}` };
    }
    const out: RecordValue[] = [];
    for (let i = 0; i < v.length; i += 1) {
      const el = checkAt(`${path}[${i}]`, v[i], type.element);
      if (!el.ok) return el;
      out.push(el.value);
    }
    return { ok: true, value: out };
  }
  if (type.kind === "record") {
    if (v === null || typeof v !== "object" || Array.isArray(v)) {
      const what = path ? `field "${path}"` : "root";
      return { ok: false, message: `prompt response ${what} expected an object, got ${typeName(v)}` };
    }
    const rec = v as Record<string, unknown>;
    const out: { [key: string]: RecordValue } = {};
    for (const f of type.fields) {
      const fp = path ? `${path}.${f.name}` : f.name;
      // A key that is absent or `null` means absent; an absent required field is an error.
      if (!(f.name in rec) || rec[f.name] === null) {
        if (f.optional) continue;
        return { ok: false, message: `prompt response is missing required field "${fp}"` };
      }
      const fv = checkAt(fp, rec[f.name], f.type);
      if (!fv.ok) return fv;
      out[f.name] = fv.value;
    }
    // Unknown keys are dropped (not copied into `out`).
    return { ok: true, value: out };
  }
  // type_ref: `returns` strings never contain one (rejected at parse); defensive.
  return { ok: false, message: `prompt response field "${path}" has an unresolved type reference` };
}

/**
 * Check a parsed JSON value against a type. On success the returned value is
 * canonical: keys in declared order, absent optionals omitted, unknown keys
 * dropped. A failure is a deterministic post-processing error and is not retried.
 */
export function checkValue(value: unknown, type: TypeExpr): CheckResult {
  return checkAt("", value, type);
}

/** Canonicalise a value that already matches `type` (keys ordered, optionals/unknowns dropped). */
function canonicalize(value: unknown, type: TypeExpr): RecordValue {
  if (type.kind === "record") {
    const rec = (value ?? {}) as Record<string, unknown>;
    const out: { [key: string]: RecordValue } = {};
    for (const f of type.fields) {
      if (!(f.name in rec) || rec[f.name] === null || rec[f.name] === undefined) continue;
      out[f.name] = canonicalize(rec[f.name], f.type);
    }
    return out;
  }
  if (type.kind === "array") {
    const arr = Array.isArray(value) ? value : [];
    return arr.map((el) => canonicalize(el, type.element));
  }
  return value as RecordValue;
}

/** Compact JSON in canonical order: no whitespace, keys as the type declares them. */
export function canonicalJson(value: unknown, type: TypeExpr): string {
  return JSON.stringify(canonicalize(value, type));
}

/**
 * Bind a checked record into scope vars. The capture name holds the record's
 * canonical JSON; each legacy `${capture}_${field}` export holds the field's
 * text — a scalar / enum as its text, a record or array as canonical JSON, and
 * an absent optional as "". The per-field exports are kept for compatibility.
 */
export function bindTypedCapture(
  vars: Map<string, string>,
  captureName: string,
  record: { [key: string]: RecordValue },
  fields: TypeField[],
): void {
  vars.set(captureName, canonicalJson(record, { kind: "record", fields }));
  for (const field of fields) {
    const key = `${captureName}_${field.name}`;
    if (!Object.prototype.hasOwnProperty.call(record, field.name)) {
      vars.set(key, "");
    } else if (field.type.kind === "record" || field.type.kind === "array") {
      vars.set(key, canonicalJson(record[field.name], field.type));
    } else {
      vars.set(key, String(record[field.name]));
    }
  }
}

function describeFields(fields: TypeField[]): string {
  return fields.map((f) => `${f.name}${f.optional ? " (optional)" : ""}: ${describeType(f.type)}`).join(", ");
}

function describeType(type: TypeExpr): string {
  if (type.kind === "scalar") return type.type;
  if (type.kind === "enum") return `one of ${type.values.map((v) => `"${v}"`).join(", ")}`;
  if (type.kind === "record") return `an object with { ${describeFields(type.fields)} }`;
  if (type.kind === "array") {
    return type.element.kind === "record"
      ? `an array of objects, each with { ${describeFields(type.element.fields)} }`
      : `an array of ${describeType(type.element)}`;
  }
  return type.alias ? `${type.alias}.${type.name}` : type.name;
}

/**
 * The instruction appended to the prompt body telling the agent what JSON to
 * return. Nested records, arrays, enums, and optional fields are described in
 * plain words, one line per top-level field, so agents produce them reliably.
 */
export function describeSchema(fields: TypeField[]): string {
  const head = "\n\nRespond with exactly one line of valid JSON (no markdown, no explanation)";
  if (fields.length === 0) return `${head}: {}`;
  const lines = fields.map((f) => `- ${f.name}${f.optional ? " (optional)" : ""}: ${describeType(f.type)}`);
  return `${head} with these fields:\n${lines.join("\n")}`;
}
