import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parsejaiphWithTrivia } from "../parser";

// A trailing `# …` comment is accepted after any complete def-body statement and
// after a block-opening `{`, outside any string / `"""` block / script body. It
// parses away and is kept only as formatter trivia (`trailingComment`). These
// tests pin that contract and the "preceded by whitespace, outside strings"
// boundary from the required behavior.

function mainSteps(body: string): { ast: ReturnType<typeof parsejaiphWithTrivia>["ast"]; trivia: ReturnType<typeof parsejaiphWithTrivia>["trivia"] } {
  const source = `export def main(input) {\n${body}\n}\n`;
  return parsejaiphWithTrivia(source, "t.jh");
}

describe("trailing # comment", () => {
  it("parses after each previously-rejected statement form", () => {
    const forms = [
      'log "x"  # c',
      "helper(input)  # c",
      "const b = helper(input)  # c",
      "const y = 'date +%s'()  # c",
      "return input  # c",
      "log input  # c",
    ];
    for (const form of forms) {
      assert.doesNotThrow(() => mainSteps(`  ${form}`), `should parse: ${form}`);
    }
  });

  it("parses after a block-opening `{`", () => {
    assert.doesNotThrow(() => mainSteps('  if input == "a" {  # c\n    log "y"\n  }'));
    assert.doesNotThrow(() => mainSteps("  for line in input {  # c\n    log line\n  }"));
  });

  it("captures the comment as trailingComment trivia on the step, not in the AST", () => {
    const { ast, trivia } = mainSteps('  log "x"  # forces a thing');
    const step = ast.defs![0]!.steps[0]!;
    assert.equal(trivia.getNode(step)?.trailingComment, "# forces a thing");
    // The semantic step carries no comment text itself.
    assert.ok(!JSON.stringify(step).includes("forces a thing"));
  });

  it("requires whitespace before the `#` — `log \"x\"# c` is still E_PARSE", () => {
    assert.throws(() => mainSteps('  log "x"# c'), /E_PARSE/);
  });

  it("leaves `#` untouched inside a string, a \"\"\" block, and a script body", () => {
    // `#` inside a double-quoted string is content, no comment is stripped.
    const inString = mainSteps('  log "a # b"');
    const sayStep = inString.ast.defs![0]!.steps[0]!;
    assert.equal(inString.trivia.getNode(sayStep)?.trailingComment, undefined);

    // `#` inside a `"""` block and a fenced script body stays in the body.
    assert.doesNotThrow(() => mainSteps('  const a = """\n  line # keep\n  """'));
    assert.doesNotThrow(() => mainSteps("  const b = 'echo \"# keep\"'()"));
  });
});
