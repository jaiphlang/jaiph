/**
 * One JSON Schema mapping for the Jaiph type grammar, shared by `jaiph mcp`
 * (`tools/list` `inputSchema` / `outputSchema`) and `jaiph serve` (OpenAPI
 * request / response bodies).
 *
 * The input is an already-expanded {@link TypeExpr} (every `type_ref` inlined by
 * `expandType` in `src/type-world.ts`), so named and imported types appear inline
 * with no `$ref`. The mapping, per typed-records follow-up:
 *   - `string` / `number` / `boolean` → `{ "type": … }`.
 *   - an enum          → `{ "type": "string", "enum": [ … ] }`.
 *   - `[T]`            → `{ "type": "array", "items": … }`.
 *   - a record         → `{ "type": "object", "properties": { … },
 *                            "required": [non-optional fields, declared order],
 *                            "additionalProperties": false }`.
 *   - an untyped param → `{ "type": "string" }` (see {@link UNTYPED_PARAM_SCHEMA}).
 *
 * Layer-0 leaf: imports only the type grammar (`./prompt-schema`); no I/O.
 */

import { unwrapOptional, type TypeExpr } from "./prompt-schema";

/** A JSON Schema fragment (an object the server emits verbatim). */
export type JsonSchema = Record<string, unknown>;

/** The schema for a parameter with no declared type: a plain string. */
export const UNTYPED_PARAM_SCHEMA: JsonSchema = { type: "string" };

/**
 * JSON Schema for one already-expanded type. A `type_ref` should never reach
 * here (callers expand first); it falls back to a string schema defensively.
 */
export function typeToJsonSchema(type: TypeExpr): JsonSchema {
  if (type.kind === "scalar") return { type: type.type };
  if (type.kind === "enum") return { type: "string", enum: [...type.values] };
  if (type.kind === "array") return { type: "array", items: typeToJsonSchema(type.element) };
  if (type.kind === "optional") return typeToJsonSchema(type.type);
  if (type.kind === "record") {
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const f of type.fields) {
      const { type: ft, optional } = unwrapOptional(f.type);
      properties[f.name] = typeToJsonSchema(ft);
      if (!optional) required.push(f.name);
    }
    return { type: "object", properties, required, additionalProperties: false };
  }
  // type_ref: unresolved (defensive — expansion happens before this call).
  return { ...UNTYPED_PARAM_SCHEMA };
}
