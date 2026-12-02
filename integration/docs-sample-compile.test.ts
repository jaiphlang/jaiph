import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parsejaiphWithTrivia } from "../src/parser";

// Every ```jaiph / ```jh fenced block in docs/*.md and README.md must parse, so
// a published sample can never show syntax the compiler rejects (this is what
// caught the trailing-`#`-comment gap). Statement fragments are wrapped in a
// `def` (or a `test` block for test-DSL fragments) before parsing; full modules
// parse as written. Parsing — not full validation — is the bar, because samples
// freely reference defs, scripts, and modules they do not define.
//
// A fence opts out with an HTML comment on the line directly before it:
//   <!-- no-compile: <reason> -->
// used for samples that show an error on purpose or are deliberate fragments.
// Every opt-out must carry a non-empty reason.

const REPO_ROOT = process.cwd();

interface Block {
  file: string;
  index: number;
  line: number;
  body: string;
  optOut?: string;
}

function docFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "docs/*.md", "README.md"], { cwd: REPO_ROOT })
    .toString()
    .trim();
  return out ? out.split("\n") : [];
}

const OPT_OUT_RE = /<!--\s*no-compile:\s*(.*?)\s*-->/;

function blocks(file: string): Block[] {
  const source = readFileSync(join(REPO_ROOT, file), "utf8");
  const lines = source.split("\n");
  const out: Block[] = [];
  let index = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^```(jaiph|jh)\s*$/.exec(lines[i]!);
    if (!m) continue;
    const start = i + 1;
    let end = start;
    while (end < lines.length && !/^```\s*$/.test(lines[end]!)) end++;
    const body = lines.slice(start, end).join("\n");
    // Opt-out marker on the line directly before the fence (skipping one blank).
    let probe = i - 1;
    if (probe >= 0 && lines[probe]!.trim() === "") probe -= 1;
    const optMatch = probe >= 0 ? OPT_OUT_RE.exec(lines[probe]!) : null;
    out.push({ file, index: ++index, line: start, body, optOut: optMatch?.[1] });
    i = end;
  }
  return out;
}

/** Does `body` parse as a standalone module, a def body, or a test block? */
function parsesSomehow(body: string): { ok: true } | { ok: false; error: string } {
  const attempts: Array<[string, string]> = [
    [body, "t.jh"],
    [body, "t.test.jh"],
    [`export def main(input) {\n${body}\n}\n`, "t.jh"],
    [`test "doc sample" {\n${body}\n}\n`, "t.test.jh"],
  ];
  let firstError = "";
  for (const [source, filePath] of attempts) {
    try {
      parsejaiphWithTrivia(source, filePath);
      return { ok: true };
    } catch (err) {
      if (!firstError) firstError = (err as Error).message.split("\n")[0]!;
    }
  }
  return { ok: false, error: firstError };
}

const allBlocks = docFiles().flatMap(blocks);

test("docs sample compile: every jaiph/jh fenced block parses or opts out with a reason", () => {
  assert.ok(allBlocks.length > 25, `expected many doc samples, found ${allBlocks.length}`);
  const failures: string[] = [];
  for (const b of allBlocks) {
    if (b.optOut !== undefined) {
      assert.ok(b.optOut.length > 0, `${b.file}:${b.line}: no-compile marker must carry a reason`);
      continue;
    }
    const result = parsesSomehow(b.body);
    if (!result.ok) failures.push(`${b.file}:${b.line} (block ${b.index}): ${result.error}`);
  }
  assert.deepEqual(failures, [], `doc samples that do not parse (add a \`<!-- no-compile: reason -->\` for error examples):\n${failures.join("\n")}`);
});

test("docs sample compile: language.md and testing.md samples all compile (no opt-outs)", () => {
  for (const b of allBlocks.filter((x) => x.file === "docs/language.md" || x.file === "docs/testing.md")) {
    if (b.optOut !== undefined) {
      // An opt-out here must be an on-purpose error sample: its body must not parse.
      assert.equal(parsesSomehow(b.body).ok, false, `${b.file}:${b.line}: opt-out sample unexpectedly parses — remove the no-compile marker`);
      continue;
    }
    assert.equal(parsesSomehow(b.body).ok, true, `${b.file}:${b.line} (block ${b.index}) must compile`);
  }
});
