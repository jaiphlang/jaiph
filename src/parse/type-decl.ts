import type { TypeDeclDef } from "../types";
import { fail } from "./core";
import { declHead, isPunct, type BodyCursor } from "./body-cursor";
import { parseTypeSpan, typeTokensFrom } from "./type-expr";

// Parse a top-level `[export] type Name = <type_expr>` declaration. `type` is a
// contextual keyword (see `topLevelKeyword`): this parser runs only after the
// dispatcher has confirmed the `type NAME =` shape. A record type may span
// lines while a `{` / `[` is open; the grammar is the one type parser
// (`type-expr.ts`).

export function parseTypeDeclBlock(
  cursor: BodyCursor,
  at: number,
  pendingComments: string[],
): { typeDecl: TypeDeclDef; next: number; exported: boolean } {
  const filePath = cursor.filePath;
  const lineNo = cursor.lineNo(at);
  const toks = cursor.lineTokensOf(at);

  const head = declHead(toks, "type");
  const eq = head ? toks[head.at + 2] : undefined;
  if (!head || head.name.kind !== "ident" || !isPunct(eq, "=")) {
    fail(filePath, "invalid type declaration: [export] type Name = <type>", lineNo, 1);
  }
  const exported = head!.at === 1;
  const nameTok = head!.name;

  // Naming rule (checked here, once): a declared type name starts uppercase.
  // References are not checked by case; the type world resolves them by name.
  if (!/^[A-Z]/.test(nameTok.text)) {
    const capitalized = nameTok.text.charAt(0).toUpperCase() + nameTok.text.slice(1);
    fail(filePath, `type names start with an uppercase letter: ${capitalized}`, lineNo, nameTok.col);
  }

  const { toks: typeToks, next } = typeTokensFrom(cursor, eq!.offset + eq!.text.length);
  const type = parseTypeSpan(filePath, typeToks, 0, typeToks.length, "reject");

  const typeDecl: TypeDeclDef = {
    name: nameTok.text,
    type,
    loc: { line: lineNo, col: 1 },
    ...(pendingComments.length ? { comments: [...pendingComments] } : {}),
  };
  return { typeDecl, next, exported };
}
