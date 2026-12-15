import type { TopLevelEmitOrder } from "../types";

/** One line inside `config { }`: comment or assignment (formatter round-trip order). */
export type ConfigBodyPart =
  | { kind: "comment"; text: string }
  | {
      kind: "assign";
      key: string;
      /**
       * Source spelling of an unquoted string value (`model`, `${model}`). Absent
       * when the author wrote a quoted string, so the formatter keeps it quoted.
       */
      bareSource?: string;
    };

/**
 * Per-node source-fidelity data. Each field is optional; presence indicates a
 * particular surface form chosen by the author that the formatter needs to
 * round-trip. The validator/emitter never look at this map.
 *
 * - `tripleQuoted`: the literal/return/log/logerr/fail/send/const was written
 *   as `"""..."""`. The AST string is the *dedented* form (so runtime &
 *   validator don't need this flag); the original raw body is in `rawBody`.
 * - `rawBody`: original triple-quoted body (without surrounding `"""`).
 *   Non-prompt triple-quoted forms (`const` / `log` / …) re-emit this verbatim
 *   so author margin is preserved; triple-quoted **prompt** bodies are
 *   re-indented from the dedented AST string instead.
 * - `bareSource`: `return foo`, `return foo.bar`, and `stdin foo` /
 *   `stdin foo.bar` sugar — formatter re-emits the bare form instead of
 *   `"${foo}"`.
 * - `bodyKind` (prompt): `"string" | "identifier" | "triple_quoted"`.
 * - `bodyIdentifier` (prompt): identifier name when `bodyKind === "identifier"`.
 * - `scriptBodyKind` (script, inline_script expr): `"oneline" | "fenced"`.
 * - `returnsOnNextLine` (one-line script): `returns T` was written on the
 *   line after the body; the formatter keeps it there.
 * - `leadingComments`: `#` lines immediately before an import / channel /
 *   test block / env decl.
 * - `trailingComment`: a `# …` comment written after a def-body step on the
 *   same line (incl. the `#`). The formatter re-emits it after the step's first
 *   line, normalised to two spaces before the `#`.
 */
export interface NodeTrivia {
  tripleQuoted?: boolean;
  rawBody?: string;
  bareSource?: string;
  bodyKind?: "string" | "identifier" | "triple_quoted";
  bodyIdentifier?: string;
  scriptBodyKind?: "oneline" | "fenced";
  returnsOnNextLine?: boolean;
  leadingComments?: string[];
  trailingComment?: string;
  /** Order and comment lines inside `config { … }`; keyed on the metadata object. */
  configBodySequence?: ConfigBodyPart[];
}

/** Module-level source-fidelity data not tied to a specific node. */
export interface ModuleTrivia {
  configLeadingComments?: string[];
  configBodySequence?: ConfigBodyPart[];
  trailingTopLevelComments?: string[];
  topLevelOrder?: TopLevelEmitOrder[];
}

/**
 * Trivia store. The parser builds it alongside the semantic AST and returns
 * both via `parsejaiph`. The formatter reads it; nobody else does.
 */
export class Trivia {
  private nodes = new WeakMap<object, NodeTrivia>();
  private moduleData: ModuleTrivia = {};

  setNode(node: object, info: NodeTrivia): void {
    const existing = this.nodes.get(node);
    if (existing) {
      Object.assign(existing, info);
    } else {
      this.nodes.set(node, { ...info });
    }
  }

  getNode(node: object): NodeTrivia | undefined {
    return this.nodes.get(node);
  }

  setModule(info: Partial<ModuleTrivia>): void {
    Object.assign(this.moduleData, info);
  }

  getModule(): ModuleTrivia {
    return this.moduleData;
  }
}

export function createTrivia(): Trivia {
  return new Trivia();
}
