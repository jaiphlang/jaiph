#!/usr/bin/env bash

# Contract: `env { … }` is the block spelling of the child-env clause on a
# script or a named prompt, next to the flat `use KEY …` list.
#  - a bare `KEY` passes the grant of KEY through (same as `use KEY`);
#  - `NAME: host.KEY` / `NAME: "…${host.KEY}…"` sets only NAME in that child,
#    from the grant of KEY; the source key does not reach the child;
#  - `NAME: db.host` / `"${db.host}"` reads a module const (no grant needed);
#  - `jaiph run` pre-flights every requested key (bare, host.KEY, ${host.KEY})
#    and aborts with E_ENV_MISSING before any child starts;
#  - an inline script still receives no granted key.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "env_clause"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

unset PASSWORD HOST DB DB_URL GH_TOKEN TOKEN_WORK || true

e2e::file "scripts.jh" <<'EOF'
const db = { name: "app", host: "localhost" }

script migrate env {
  DATABASE_URL: "postgres://${host.USER}:${host.PASSWORD}@${host.HOST}/${host.DB}"
} = 'echo "url=$DATABASE_URL pw=${PASSWORD:-<unset>} host=${HOST:-<unset>} db=${DB:-<unset>}"'

script connect env {
  DATABASE_URL: host.DB_URL
} = 'echo "url=$DATABASE_URL src=${DB_URL:-<unset>}"'

script from_const env {
  PGHOST: db.host
  PGDATABASE: db.name
  DATABASE_URL: "postgres://${db.host}/${db.name}"
} = 'echo "$PGHOST $PGDATABASE $DATABASE_URL"'

script flat use GH_TOKEN = 'echo "flat=${GH_TOKEN:-<unset>}"'

export def main() {
  const m = migrate()
  const c = connect()
  const f = from_const()
  const u = flat()
  const i = 'echo "inline=${DB:-<unset>}"'()
  return "${m} | ${c} | ${f} | ${u} | ${i}"
}
EOF

e2e::section "env { } bindings, a const path, and flat use reach the right children"

run_out="$(PASSWORD=pw HOST=dbhost DB=appdb DB_URL=postgres://x/y GH_TOKEN=gh \
  e2e::run "scripts.jh" --env USER=dbuser --env PASSWORD --env HOST --env DB --env DB_URL --env GH_TOKEN)"
e2e::expect_stdout "${run_out}" <<'EOF'

Jaiph: Running scripts.jh

def main
  ▸ script migrate
  ✓ script migrate (<time>)
  ▸ script connect
  ✓ script connect (<time>)
  ▸ script from_const
  ✓ script from_const (<time>)
  ▸ script flat
  ✓ script flat (<time>)
  ▸ script __inline_<id>
  ✓ script __inline_<id> (<time>)
✓ PASS def main (<time>)

url=postgres://dbuser:pw@dbhost/appdb pw=<unset> host=<unset> db=<unset> | url=postgres://x/y src=<unset> | localhost app postgres://localhost/app | flat=gh | inline=<unset>
EOF

e2e::section "dropping one requested --env is E_ENV_MISSING before any child starts"

for dropped in PASSWORD DB_URL GH_TOKEN; do
  args=()
  for key in PASSWORD HOST DB DB_URL GH_TOKEN; do
    [[ "${key}" == "${dropped}" ]] || args+=(--env "${key}")
  done
  missing_out=""
  if missing_out="$(PASSWORD=pw HOST=dbhost DB=appdb DB_URL=postgres://x/y GH_TOKEN=gh \
    e2e::run "scripts.jh" --env USER=dbuser "${args[@]}" 2>&1)"; then
    e2e::fail "env clause: run should abort when ${dropped} was not granted"
  fi
  # assert_contains: the error names the absolute module path.
  e2e::assert_contains "${missing_out}" "E_ENV_MISSING" "env clause: ungranted ${dropped} aborts"
  e2e::assert_contains "${missing_out}" "uses ${dropped} but it was not granted; pass --env ${dropped}" \
    "env clause: E_ENV_MISSING names ${dropped}"
  if [[ "${missing_out}" == *"Jaiph: Running"* ]]; then
    e2e::fail "env clause: no child may start when ${dropped} is missing"
  fi
done

e2e::section "named prompts: env { GH_TOKEN } and a credential binding"

AGENT="${TEST_DIR}/echo-agent.sh"
cat > "${AGENT}" <<'AGENT_EOF'
#!/usr/bin/env bash
cat > /dev/null
printf '%s\n' "GH=[${GH_TOKEN:-<unset>}] KEY=[${ANTHROPIC_API_KEY:-<unset>}] SRC=[${TOKEN_WORK:-<unset>}]"
AGENT_EOF
chmod 755 "${AGENT}"

e2e::file "prompts.jh" <<'EOF'
prompt analyze(log) env { GH_TOKEN } = "${log}"

prompt work(task) env {
  ANTHROPIC_API_KEY: "${host.TOKEN_WORK}"
} = "${task}"

export def main() {
  const a = prompt analyze("a")
  const w = prompt work("w")
  return "${a} | ${w}"
}
EOF

prompt_out="$(GH_TOKEN=gh TOKEN_WORK=work-key JAIPH_AGENT_BACKEND=cursor JAIPH_AGENT_COMMAND="${AGENT}" \
  e2e::run "prompts.jh" --env GH_TOKEN --env TOKEN_WORK)"
# assert_contains: the agent-command tree lines are path-normalized and the
# prompt stream lines vary, so full-tree equality is not feasible here.
e2e::assert_contains "${prompt_out}" "GH=[gh] KEY=[<unset>] SRC=[<unset>]" \
  "analyze gets GH_TOKEN and nothing else"
e2e::assert_contains "${prompt_out}" "GH=[<unset>] KEY=[work-key] SRC=[<unset>]" \
  "work gets ANTHROPIC_API_KEY from the TOKEN_WORK grant only"

e2e::pass "env { } clause grants, bindings, const paths, and pre-flight hold"
