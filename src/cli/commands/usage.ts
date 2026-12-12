import {
  AGENT_BACKENDS,
  defaultUsageBackend,
  parseAgentBackend,
  readAgentUsage,
  type AgentUsage,
  type UsageReadOptions,
} from "../shared/agent-usage";

const USAGE_USAGE =
  "Usage: jaiph usage [--json] [--backend claude|cursor|codex]\n\n" +
  "Report the plan usage of the agent credential this process runs with.\n" +
  "claude with a stored login runs `claude -p \"/usage\"` and reports the session and\n" +
  "weekly percent used; an API key or setup-token token, cursor, and codex report only\n" +
  "whether the credential authenticates. Time limit: 120s for claude, 60s otherwise.\n\n" +
  "  --json             print one JSON object: {backend, logged_in, quota: {session, week}, resets_at, error}\n" +
  "  --backend <name>   backend to read (default: JAIPH_AGENT_BACKEND, else cursor)\n" +
  "  -h, --help         show this help\n";

function formatHuman(u: AgentUsage): string {
  if (!u.logged_in) return `${u.backend}: not logged in — ${u.error ?? "unknown error"}\n`;
  const pct = (v: number | null): string => (v === null ? "not reported" : `${v}% used`);
  const resets = u.resets_at ? `, session resets ${u.resets_at}` : "";
  return `${u.backend}: logged in — session ${pct(u.quota.session)}, week ${pct(u.quota.week)}${resets}\n`;
}

/**
 * `jaiph usage [--json] [--backend <name>]`. Exits 0 whenever a reading was
 * taken (a logged-out credential is a reading, not a failure); 1 on a usage
 * error. `env`, `opts`, and the stdout sink are injectable for tests.
 */
export async function runUsage(
  rest: string[],
  env: NodeJS.ProcessEnv = process.env,
  opts: UsageReadOptions = {},
  out: { write: (text: string) => unknown } = process.stdout,
): Promise<number> {
  let json = false;
  let backendArg: string | undefined;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "-h" || arg === "--help") {
      out.write(USAGE_USAGE);
      return 0;
    }
    if (arg === "--json") json = true;
    else if (arg === "--backend" && i + 1 < rest.length) backendArg = rest[++i];
    else {
      process.stderr.write(`jaiph usage: unexpected argument "${arg}"\n${USAGE_USAGE}`);
      return 1;
    }
  }
  const backend = backendArg === undefined ? defaultUsageBackend(env) : parseAgentBackend(backendArg);
  if (backend === null) {
    process.stderr.write(`jaiph usage: --backend must be one of ${AGENT_BACKENDS.join(", ")}, got "${backendArg}"\n`);
    return 1;
  }
  const usage = await readAgentUsage(backend, env, opts);
  out.write(json ? `${JSON.stringify(usage)}\n` : formatHuman(usage));
  return 0;
}
