import type { TypeDeclDef } from "../types";
import { parseTypeExpr } from "../prompt-schema";
import { fail, failTypeParse } from "./core";
import { declHead, isPunct, type BodyCursor } from "./body-cursor";

// Parse a top-level `[export] type Name = <type_expr>` declaration. `type` is a
// contextual keyword (see `topLevelKeyword`): this parser runs only after the
// dispatcher has confirmed the `type NAME =` shape. A record type may span
// lines — the type source is collected by matching `{` / `[` brackets across
// lines (string contents excluded) — and the grammar itself is the shared type
// grammar in `src/prompt-schema.ts`.

/** Net bracket depth of `s` (`{`/`[` minus `}`/`]`), ignoring `"…"` strings. */
function bracketDepth(s: string): number {
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (inStr) {
      if (c === "\\" && s[i + 1] === '"') i += 1;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{" || c === "[") depth += 1;
    else if (c === "}" || c === "]") depth -= 1;
  }
  return depth;
}

export function parseTypeDeclBlock(
  cursor: BodyCursor,
  at: number,
  pendingComments: string[],
): { typeDecl: TypeDeclDef; next: number; exported: boolean } {
  const filePath = cursor.filePath;
  const lineNo = cursor.lineNo(at);
  const raw = cursor.text(at);
  const toks = cursor.lineTokensOf(at);

  const head = declHead(toks, "type");
  const eq = head ? toks[head.at + 2] : undefined;
  if (!head || head.name.kind !== "ident" || !isPunct(eq, "=")) {
    fail(filePath, "invalid type declaration: [export] type Name = <type>", lineNo, 1);
  }
  const exported = head!.at === 1;
  const nameTok = head!.name;

  if (!/^[A-Z]/.test(nameTok.text)) {
    const capitalized = nameTok.text.charAt(0).toUpperCase() + nameTok.text.slice(1);
    fail(filePath, `type names start with an uppercase letter: ${capitalized}`, lineNo, nameTok.col);
  }

  // Collect the type-expression source: the rest of this line, plus following
  // lines while a record / array bracket is still open.
  const afterEq = eq!.col - 1 + eq!.text.length;
  let source = raw.slice(afterEq);
  let last = at;
  while (bracketDepth(source) > 0 && !cursor.atEnd(cursor.next(last))) {
    last = cursor.next(last);
    source += "\n" + cursor.text(last);
  }

  const typeStartCol = afterEq + (source.length - source.trimStart().length) + 1;
  const parsed = parseTypeExpr(source);
  if (!parsed.ok) {
    failTypeParse(filePath, parsed.code, parsed.message, lineNo, typeStartCol);
  }

  const typeDecl: TypeDeclDef = {
    name: nameTok.text,
    type: parsed.type,
    loc: { line: lineNo, col: 1 },
    ...(pendingComments.length ? { comments: [...pendingComments] } : {}),
  };
  return { typeDecl, next: cursor.next(last), exported };
}
