import { readFileSync, writeFileSync } from "node:fs";
import { errText, JaiphError } from "../../errors";
import { resolve } from "node:path";
import { parsejaiphWithTrivia } from "../../parser";
import { emitModule } from "../../format";
import { hasHelpFlag } from "../shared/usage";

const FORMAT_USAGE =
  "Usage: jaiph format [--check] [--indent <n>] <file.jh ...>\n\n" +
  "Rewrite .jh files into canonical style.\n\n" +
  "  --check         exit non-zero when file(s) need formatting (no writes)\n" +
  "  --indent <n>    spaces per indent level (default: 2)\n" +
  "  -h, --help      show this help\n\n" +
  "Example:\n" +
  "  jaiph format flow.jh\n";

/**
 * The removed flat `use KEY …` list at `line:col` (where the parser stopped)
 * rewritten to the `env { KEY, … }` block that replaces it, or null when the
 * text there is not such a list.
 */
function rewriteUseAt(source: string, line: number, col: number): string | null {
  const lines = source.split("\n");
  const text = lines[line - 1];
  if (text === undefined) return null;
  const m = /^use((?:[ \t]+(?!returns\b)[A-Za-z_][A-Za-z0-9_]*)+)(?=[ \t]*(?:=|returns\b|#|\r?$))/.exec(text.slice(col - 1));
  if (!m) return null;
  const keys = m[1]!.trim().split(/\s+/);
  lines[line - 1] = `${text.slice(0, col - 1)}env { ${keys.join(", ")} }${text.slice(col - 1 + m[0].length)}`;
  return lines.join("\n");
}

/** Parse `source`, migrating each flat `use KEY …` clause the parser rejects to an `env` block. */
function parseMigratingUse(source: string, abs: string): ReturnType<typeof parsejaiphWithTrivia> {
  for (;;) {
    try {
      return parsejaiphWithTrivia(source, abs);
    } catch (err) {
      const next = err instanceof JaiphError && err.code === "E_PARSE" ? rewriteUseAt(source, err.line, err.col) : null;
      if (next === null) throw err;
      source = next;
    }
  }
}

/**
 * `source` (the text of `.jh` file `abs`) in canonical style: what `jaiph
 * format` writes and `jaiph lsp` returns for `textDocument/formatting`. Throws
 * on a parse error.
 */
export function formatSource(source: string, abs: string, indent: number): string {
  // Preserve shebang if present — the parser skips it but we need to re-emit it.
  const firstLine = source.split(/\r?\n/, 1)[0]!;
  const parsed = parseMigratingUse(source, abs);
  const formatted = emitModule(parsed.ast, parsed.trivia, { indent });
  return firstLine.startsWith("#!") ? `${firstLine}\n\n${formatted}` : formatted;
}

export function runFormat(args: string[]): number {
  if (hasHelpFlag(args)) {
    process.stdout.write(FORMAT_USAGE);
    return 0;
  }
  let check = false;
  let indent = 2;
  const files: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--check") {
      check = true;
      continue;
    }
    if (args[i] === "--indent") {
      const val = args[i + 1];
      if (!val || !/^[0-9]+$/.test(val)) {
        process.stderr.write("--indent requires a positive integer\n");
        return 1;
      }
      indent = Number(val);
      i += 1;
      continue;
    }
    files.push(args[i]);
  }

  if (files.length === 0) {
    process.stderr.write("Usage: jaiph format [--check] [--indent <n>] <file.jh ...>\n");
    return 1;
  }

  let needsChanges = false;

  for (const file of files) {
    const abs = resolve(file);
    if (!abs.endsWith(".jh")) {
      process.stderr.write(`format expects .jh files: ${file}\n`);
      return 1;
    }

    let source: string;
    try {
      source = readFileSync(abs, "utf-8");
    } catch {
      process.stderr.write(`cannot read file: ${file}\n`);
      return 1;
    }

    let formatted: string;
    try {
      formatted = formatSource(source, abs, indent);
    } catch (err) {
      process.stderr.write(`parse error: ${errText(err)}\n`);
      return 1;
    }

    if (check) {
      if (formatted !== source) {
        process.stderr.write(`${file}: needs formatting\n`);
        needsChanges = true;
      }
    } else {
      if (formatted !== source) {
        writeFileSync(abs, formatted, "utf-8");
      }
    }
  }

  return check && needsChanges ? 1 : 0;
}
