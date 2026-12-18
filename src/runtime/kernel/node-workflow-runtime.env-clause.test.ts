// `env { }` clause spawn contract (see buildClauseEnv in env-allowlist.ts):
//  - a bare `env { KEY }` passes the grant value of KEY through, like `use KEY`;
//  - a binding `NAME: host.KEY` / `"…${host.KEY}…"` sets only NAME, from the
//    grant; the source key itself does not reach the child;
//  - a binding to a const path (`db.host`, `"${db.host}"`) needs no grant;
//  - on a named prompt a binding replaces the automatic backend credential;
//  - a flat `use` list keeps working unchanged next to it.

import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { buildRuntimeGraph } from "./graph";
import { inlineScriptName, moduleScriptFileName, nestedScriptName } from "../../inline-script-name";
import { NodeWorkflowRuntime, _scriptSpawn } from "./node-workflow-runtime";

/** Fake script child that closes 0 on the next tick. */
function fakeChild(): EventEmitter {
  const stream = (): EventEmitter & { setEncoding: () => void } => Object.assign(new EventEmitter(), { setEncoding: () => {} });
  const child = Object.assign(new EventEmitter(), { stdout: stream(), stderr: stream() });
  setImmediate(() => child.emit("close", 0));
  return child;
}

/** Record every script spawn env while `fn` runs. */
async function withSpawnSpy(fn: (envs: NodeJS.ProcessEnv[]) => Promise<void>): Promise<void> {
  const envs: NodeJS.ProcessEnv[] = [];
  const orig = _scriptSpawn.spawn;
  _scriptSpawn.spawn = ((_c: string, _a: string[], opts: { env: NodeJS.ProcessEnv }) => {
    envs.push(opts.env);
    return fakeChild() as unknown as ReturnType<typeof _scriptSpawn.spawn>;
  }) as typeof _scriptSpawn.spawn;
  try {
    await fn(envs);
  } finally {
    _scriptSpawn.spawn = orig;
  }
}

/**
 * Run `lines` as flow.jh with the given grant; return each script spawn env in
 * order. `files(jh)` names the emitted script files the runtime resolves.
 */
async function scriptEnvs(lines: string[], grant: Record<string, string>, files: (jh: string) => string[]): Promise<NodeJS.ProcessEnv[]> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-env-clause-"));
  try {
    const scriptsDir = join(root, "scripts");
    mkdirSync(scriptsDir, { recursive: true });
    const jh = join(root, "flow.jh");
    writeFileSync(jh, `${lines.join("\n")}\n`);
    for (const name of files(jh)) writeFileSync(join(scriptsDir, name), "#!/usr/bin/env bash\necho x\n");
    const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"),
        JAIPH_SCRIPTS: scriptsDir,
        JAIPH_WORKSPACE: root,
        JAIPH_ENV_GRANT: Object.keys(grant).join(","),
      },
      cwd: root,
      suppressLiveEvents: true,
      grantValues: grant,
    });
    let out: NodeJS.ProcessEnv[] = [];
    await withSpawnSpy(async (envs) => {
      assert.equal(await runtime.runMain([]), 0);
      out = envs;
    });
    return out;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("migrate: a binding string composes DATABASE_URL from four grants; the source keys stay off the child", async () => {
  const [env] = await scriptEnvs(
    [
      "script migrate env {",
      '  DATABASE_URL: "postgres://${host.USER}:${host.PASSWORD}@${host.HOST}/${host.DB}"',
      "} = 'psql \"$DATABASE_URL\" -f migrate.sql'",
      "export def main() {",
      "  migrate()",
      "}",
    ],
    { USER: "dbuser", PASSWORD: "pw", HOST: "db.local", DB: "app" },
    (jh) => [moduleScriptFileName(jh, "migrate")],
  );
  assert.equal(env!.DATABASE_URL, "postgres://dbuser:pw@db.local/app");
  assert.notEqual(env!.USER, "dbuser", "the USER grant value is not copied onto the child");
  assert.equal(env!.PASSWORD, undefined);
  assert.equal(env!.HOST, undefined);
  assert.equal(env!.DB, undefined);
});

test("connect: `DATABASE_URL: host.DB_URL` renames the grant; DB_URL itself stays off the child", async () => {
  const [env] = await scriptEnvs(
    ["script connect env {", "  DATABASE_URL: host.DB_URL", "} = 'psql \"$DATABASE_URL\"'", "export def main() {", "  connect()", "}"],
    { DB_URL: "postgres://x/y" },
    (jh) => [moduleScriptFileName(jh, "connect")],
  );
  assert.equal(env!.DATABASE_URL, "postgres://x/y");
  assert.equal(env!.DB_URL, undefined);
});

test("from_const: const paths and ${const} need no grant", async () => {
  const [env] = await scriptEnvs(
    [
      'const db = { name: "app", host: "localhost" }',
      "const port = 5432",
      "script from_const env {",
      "  PGHOST: db.host",
      "  PGDATABASE: db.name",
      '  DATABASE_URL: "postgres://${db.host}/${db.name}"',
      "  PGPORT: port",
      "} = 'psql \"$DATABASE_URL\"'",
      "export def main() {",
      "  from_const()",
      "}",
    ],
    {},
    (jh) => [moduleScriptFileName(jh, "from_const")],
  );
  assert.equal(env!.PGHOST, "localhost");
  assert.equal(env!.PGDATABASE, "app");
  assert.equal(env!.DATABASE_URL, "postgres://localhost/app");
  assert.equal(env!.PGPORT, "5432");
});

test("bare env { KEY } and flat use KEY … both pass the grant through", async () => {
  const envs = await scriptEnvs(
    [
      "script a env { GITHUB_TOKEN } = 'echo a'",
      "script b use GITHUB_TOKEN NPM_TOKEN = 'echo b'",
      "export def main() {",
      "  a()",
      "  b()",
      "}",
    ],
    { GITHUB_TOKEN: "gh", NPM_TOKEN: "npm" },
    (jh) => [moduleScriptFileName(jh, "a"), moduleScriptFileName(jh, "b")],
  );
  assert.equal(envs[0]!.GITHUB_TOKEN, "gh");
  assert.equal(envs[0]!.NPM_TOKEN, undefined, "a reads only the key it names");
  assert.equal(envs[1]!.GITHUB_TOKEN, "gh");
  assert.equal(envs[1]!.NPM_TOKEN, "npm");
});

test("nested script: a def-local const and a grant feed a binding; inline scripts get no grant", async () => {
  const envs = await scriptEnvs(
    [
      "export def main() {",
      '  const c = "local"',
      `  script n env { X: c, Y: "\${c}-\${host.DB}" } = 'echo n'`,
      "  n()",
      "  'echo inline'()",
      "}",
    ],
    { DB: "d" },
    () => [nestedScriptName("n", "echo n"), inlineScriptName("echo inline")],
  );
  assert.equal(envs[0]!.X, "local");
  assert.equal(envs[0]!.Y, "local-d");
  assert.equal(envs[0]!.DB, undefined);
  assert.equal(envs[1]!.DB, undefined, "an inline script has no clause and receives no granted key");
});

/**
 * Run `lines` against a fake `claude` CLI on PATH that dumps its environment
 * (one file per prompt, in call order). The host ANTHROPIC_API_KEY is set, so a
 * prompt with no clause gets it automatically. Returns each agent env.
 */
async function promptEnvs(lines: string[], grant: Record<string, string>): Promise<Array<Record<string, string>>> {
  const root = mkdtempSync(join(tmpdir(), "jaiph-env-clause-prompt-"));
  const origPath = process.env.PATH;
  try {
    const binDir = join(root, "bin");
    const dumpDir = join(root, "dumps");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(dumpDir, { recursive: true });
    writeFileSync(
      join(binDir, "claude"),
      [
        "#!/usr/bin/env bash",
        `n=$(ls "${dumpDir}" | wc -l | tr -d ' ')`,
        `printenv > "${dumpDir}/$n.env"`,
        "cat > /dev/null",
        `echo '{"type":"result","result":"ok"}'`,
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    // commandExists("claude") resolves against process.env.PATH.
    process.env.PATH = `${binDir}${delimiter}${origPath ?? ""}`;
    const jh = join(root, "flow.jh");
    writeFileSync(jh, `${lines.join("\n")}\n`);
    const runtime = new NodeWorkflowRuntime(buildRuntimeGraph(jh), {
      env: {
        PATH: process.env.PATH,
        HOME: root,
        CLAUDE_CONFIG_DIR: join(root, "claude-cfg"),
        JAIPH_RUNS_DIR: join(root, ".jaiph", "runs"),
        JAIPH_AGENT_BACKEND: "claude",
        JAIPH_WORKSPACE: root,
        JAIPH_ENV_GRANT: Object.keys(grant).join(","),
        ANTHROPIC_API_KEY: "host-default",
      },
      cwd: root,
      suppressLiveEvents: true,
      grantValues: grant,
    });
    assert.equal(await runtime.runMain([]), 0);
    const files = readdirSync(dumpDir).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    return files.map((f) => {
      const env: Record<string, string> = {};
      for (const line of readFileSync(join(dumpDir, f), "utf8").split("\n")) {
        const eq = line.indexOf("=");
        if (eq > 0) env[line.slice(0, eq)] = line.slice(eq + 1);
      }
      return env;
    });
  } finally {
    process.env.PATH = origPath;
    rmSync(root, { recursive: true, force: true });
  }
}

test("named prompts: env { GITHUB_TOKEN }, per-prompt ANTHROPIC_API_KEY bindings, and no clause", async () => {
  const envs = await promptEnvs(
    [
      'prompt analyze(log) env { GITHUB_TOKEN } = """',
      "  ${log}",
      '"""',
      "prompt work(task) env {",
      '  ANTHROPIC_API_KEY: "${host.ANTHROPIC_API_KEY_WORK}"',
      '} = """',
      "  ${task}",
      '"""',
      "prompt personal(task) env {",
      '  ANTHROPIC_API_KEY: "${host.ANTHROPIC_API_KEY_PERSONAL}"',
      '} = """',
      "  ${task}",
      '"""',
      "prompt renamed(task) env { ANTHROPIC_API_KEY: host.ANTHROPIC_API_KEY_WORK } = \"${task}\"",
      'prompt plain(task) = "${task}"',
      "export def main() {",
      '  prompt analyze("l")',
      '  prompt work("t")',
      '  prompt personal("t")',
      '  prompt renamed("t")',
      '  prompt plain("t")',
      "}",
    ],
    { GITHUB_TOKEN: "gh", ANTHROPIC_API_KEY_WORK: "work-key", ANTHROPIC_API_KEY_PERSONAL: "personal-key" },
  );
  const [analyze, work, personal, renamed, plain] = envs;
  assert.equal(envs.length, 5);
  assert.equal(analyze!.GITHUB_TOKEN, "gh");
  assert.equal(work!.ANTHROPIC_API_KEY, "work-key");
  assert.equal(work!.ANTHROPIC_API_KEY_WORK, undefined, "the source key does not reach the agent");
  assert.equal(personal!.ANTHROPIC_API_KEY, "personal-key");
  assert.equal(personal!.ANTHROPIC_API_KEY_PERSONAL, undefined);
  assert.equal(renamed!.ANTHROPIC_API_KEY, "work-key", "a bare host.KEY path renames the same way");
  assert.equal(plain!.ANTHROPIC_API_KEY, "host-default", "a prompt with no clause keeps the host credential");
  assert.equal(plain!.GITHUB_TOKEN, undefined);
});

test("nested named prompt takes the same env block; flat use on a prompt still grants", async () => {
  const envs = await promptEnvs(
    [
      'prompt flat(x) use GITHUB_TOKEN NPM_TOKEN = "${x}"',
      "export def main() {",
      "  prompt inner(t) env {",
      "    ANTHROPIC_API_KEY: host.ANTHROPIC_API_KEY_WORK",
      '  } = "${t}"',
      '  prompt inner("a")',
      '  prompt flat("b")',
      "}",
    ],
    { ANTHROPIC_API_KEY_WORK: "work-key", GITHUB_TOKEN: "gh", NPM_TOKEN: "npm" },
  );
  assert.equal(envs[0]!.ANTHROPIC_API_KEY, "work-key");
  assert.equal(envs[1]!.GITHUB_TOKEN, "gh");
  assert.equal(envs[1]!.NPM_TOKEN, "npm");
});
