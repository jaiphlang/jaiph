import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Acceptance: the overnight engineer factory (`.jaiph/engineer.jh`) embeds a
// `code_philosophy` string that implementers follow. It must stay in sync with
// the agent-analyzability ADR (`docs/agent-analyzability.md`) so implementers
// see the import-graph rules and run the CI arch gate. This test fails if the
// embedded philosophy stops pointing at the ADR or the `arch:check` script, and
// if AGENT.md stops pointing at the ADR.

const REPO_ROOT = process.cwd();
const ENGINEER = join(REPO_ROOT, ".jaiph", "engineer.jh");
const DOCS_PARITY = join(REPO_ROOT, ".jaiph", "docs_parity.jh");
const AGENT_MD = join(REPO_ROOT, "AGENT.md");

// Extract the `const code_philosophy = """ ... """` block so the assertions
// bind to the philosophy an implementer actually reads, not to any incidental
// mention elsewhere in the workflow file.
function readCodePhilosophy(): string {
  const source = readFileSync(ENGINEER, "utf8");
  const m = source.match(/const code_philosophy = """([\s\S]*?)"""/);
  assert.ok(
    m,
    `.jaiph/engineer.jh must define a triple-quoted 'code_philosophy' string`,
  );
  return m![1];
}

test("engineer factory code_philosophy points at the agent-analyzability ADR", () => {
  const philosophy = readCodePhilosophy();
  assert.match(
    philosophy,
    /agent-analyzability/,
    "code_philosophy must reference docs/agent-analyzability.md so implementers read the import-graph rules",
  );
});

test("engineer factory code_philosophy requires the arch:check gate", () => {
  const philosophy = readCodePhilosophy();
  assert.match(
    philosophy,
    /arch:check/,
    "code_philosophy must tell implementers to run npm run arch:check alongside build/test",
  );
});

test("engineer factory code_philosophy points at the docs-ownership ADR", () => {
  const philosophy = readCodePhilosophy();
  assert.match(
    philosophy,
    /0003-docs-one-fact-one-owner/,
    "code_philosophy must reference design/0003-docs-one-fact-one-owner.md so implementers do not copy owned docs rules",
  );
});

test("docs_parity.jh points at the docs-ownership ADR", () => {
  const source = readFileSync(DOCS_PARITY, "utf8");
  assert.match(
    source,
    /0003-docs-one-fact-one-owner/,
    ".jaiph/docs_parity.jh must treat design/0003-docs-one-fact-one-owner.md as the owner-page rule",
  );
});

test("AGENT.md still points at the agent-analyzability ADR", () => {
  const agent = readFileSync(AGENT_MD, "utf8");
  assert.match(
    agent,
    /docs\/agent-analyzability\.md/,
    "AGENT.md must link docs/agent-analyzability.md as the import-graph source of truth",
  );
});

// Collect every backticked token in AGENT.md that names a repo-relative path
// (contains a `/`). Two kinds are excluded, each for a concrete reason:
//   - template placeholders (`<...>`), e.g. `e2e/tests/<name>.sh`, which stand
//     for a file the reader substitutes rather than a fixed path;
//   - `.jaiph/...` runtime artifacts (e.g. `.jaiph/runs`), which are created at
//     run time and gitignored, so they are contract names, not files on disk.
// Everything else — including glob patterns — must resolve, so a worker who
// follows AGENT.md never lands on a tree that does not exist.
function agentMdRepoPaths(): string[] {
  const text = readFileSync(AGENT_MD, "utf8");
  const spans = text.match(/`[^`]+`/g) ?? [];
  const paths = new Set<string>();
  for (const span of spans) {
    const inner = span.slice(1, -1);
    for (const token of inner.split(/\s+/)) {
      if (!token.includes("/")) continue;
      if (token.includes("<") || token.includes(">")) continue;
      if (token.startsWith(".jaiph/")) continue;
      paths.add(token);
    }
  }
  return [...paths];
}

// Minimal glob matcher. `fs.globSync` lands in Node 22, but the core suite
// runs on Node 20 (see .github/workflows/ci.yml), so resolve `*`/`**` patterns
// by hand: `*` matches within a path segment, `**` spans zero or more
// directories. Returns true as soon as one file matches, which is all the
// assertion below needs.
function globHasMatch(pattern: string, root: string): boolean {
  const segments = pattern.split("/");
  const segToRegExp = (seg: string): RegExp =>
    new RegExp(
      `^${seg.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`,
    );
  function walk(dir: string, idx: number): boolean {
    if (idx === segments.length) return true;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    const seg = segments[idx];
    if (seg === "**") {
      if (walk(dir, idx + 1)) return true;
      return entries.some(
        (e) => e.isDirectory() && walk(join(dir, e.name), idx),
      );
    }
    const re = segToRegExp(seg);
    return entries.some((e) => re.test(e.name) && walk(join(dir, e.name), idx + 1));
  }
  return walk(root, 0);
}

test("every backticked repo-relative path in AGENT.md exists", () => {
  const paths = agentMdRepoPaths();
  assert.ok(paths.length > 0, "AGENT.md should reference at least one repo-relative path");
  for (const path of paths) {
    if (path.includes("*")) {
      assert.ok(
        globHasMatch(path, REPO_ROOT),
        `AGENT.md references glob \`${path}\` but it matches no files`,
      );
    } else {
      assert.ok(
        existsSync(join(REPO_ROOT, path)),
        `AGENT.md references \`${path}\` but it does not exist`,
      );
    }
  }
});
