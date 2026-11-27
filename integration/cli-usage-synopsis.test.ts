import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FLAG_COMMANDS, printUsage } from "../src/cli/shared/usage";

// Acceptance: every flag a command's parser actually accepts must appear in
// that command's synopsis line in `printUsage`. This catches drift where a
// parser grows (or already has) a flag the usage text never advertises —
// e.g. `jaiph test` accepting `--env`, or `jaiph install` accepting
// `--allow-unpinned`. The accepted-flag set is read from the real source of
// truth for each command, never hand-copied, so the test fails the moment a
// parser and its synopsis disagree.

const REPO_ROOT = process.cwd();

// Render the usage block exactly as users see it, then keep only the synopsis
// section (before "Global options:"), where each command's one-line summary
// lives.
function usageSynopsis(): string {
  const chunks: string[] = [];
  const original = process.stdout.write.bind(process.stdout);
  (process.stdout as unknown as { write: (s: string) => boolean }).write = (s: string) => {
    chunks.push(s);
    return true;
  };
  try {
    printUsage();
  } finally {
    (process.stdout as unknown as { write: typeof original }).write = original;
  }
  const full = chunks.join("");
  const end = full.indexOf("Global options:");
  return end === -1 ? full : full.slice(0, end);
}

// The synopsis line for a command is the first line that, once trimmed, starts
// with `jaiph <command> `.
function synopsisLine(synopsis: string, command: string): string {
  const prefix = `jaiph ${command} `;
  for (const line of synopsis.split("\n")) {
    if (line.trim().startsWith(prefix)) return line;
  }
  throw new Error(`no synopsis line for \`jaiph ${command}\` in printUsage output`);
}

// run/serve/mcp share one declarative parser; FLAG_COMMANDS is its source of
// truth for which flags each accepts.
function sharedFlagsFor(command: string): string[] {
  return Object.entries(FLAG_COMMANDS)
    .filter(([, commands]) => (commands as string[]).includes(command))
    .map(([flag]) => flag);
}

// `jaiph install` has a bespoke parser that tests membership with
// `rest.includes("--flag")`; read those literals straight from its source.
function installFlags(): string[] {
  const source = readFileSync(join(REPO_ROOT, "src/cli/commands/install.ts"), "utf8");
  const flags = new Set<string>();
  for (const m of source.matchAll(/rest\.includes\("(--[a-z-]+)"\)/g)) {
    flags.add(m[1]);
  }
  assert.ok(flags.size > 0, "expected to detect install flags from rest.includes(...) checks");
  return [...flags];
}

// `jaiph test` consumes the shared parser's `--env` result (resolveEnvPairs),
// which is the one flag it acts on and therefore must advertise.
const COMMAND_FLAGS: Record<string, string[]> = {
  run: sharedFlagsFor("run"),
  serve: sharedFlagsFor("serve"),
  mcp: sharedFlagsFor("mcp"),
  install: installFlags(),
  test: ["--env"],
};

test("every flag a command accepts appears in its usage synopsis line", () => {
  const synopsis = usageSynopsis();
  for (const [command, flags] of Object.entries(COMMAND_FLAGS)) {
    const line = synopsisLine(synopsis, command);
    for (const flag of flags) {
      assert.ok(
        line.includes(flag),
        `jaiph ${command} accepts ${flag} but its synopsis line omits it:\n  ${line.trim()}`,
      );
    }
  }
});
