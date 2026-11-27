#!/usr/bin/env bash
#
# MCP param descriptions + undocumented-def warnings
# ===================================================
# Black-box coverage through the real `jaiph` entrypoint:
#
#   1. `jaiph mcp` emits a `# <param>: text` comment line as that parameter's
#      `inputSchema.properties[name].description` in `tools/list`, and keeps the
#      rest of the comment as the tool description without the param lines.
#
#   2. `jaiph mcp` prints one startup warning to stderr per exported def with no
#      description comment, and `jaiph run` on the same file prints no such
#      warning (it never derives tools).

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "mcp_param_descriptions"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

if ! command -v python3 >/dev/null 2>&1; then
  e2e::fail "python3 required for JSON-RPC stdout validation"
fi

# `deploy` documents both of its params; `plain` has no comment at all, so it
# is the undocumented def the warning leg checks for.
e2e::file "tools.jh" <<'EOF'
# Deploys the service.
# target: the deploy target (staging or prod)
# mode: fast or safe
export def deploy(target, mode) {
  return "${target} ${mode}"
}

export def plain(x) {
  return x
}
EOF

e2e::section "jaiph mcp exposes per-parameter descriptions in tools/list"

mcp_out="${TEST_DIR}/mcp_stdout.txt"
mcp_err="${TEST_DIR}/mcp_stderr.txt"

mcp_exit=0
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | jaiph mcp "${TEST_DIR}/tools.jh" >"${mcp_out}" 2>"${mcp_err}" || mcp_exit=$?

e2e::assert_equals "${mcp_exit}" "0" "jaiph mcp exits 0 on stdin close"

# Pull the deploy tool out of the tools/list response and print the fields the
# acceptance pins. assert_contains/full-equality is not feasible on the raw
# response (volatile serverInfo.version, interleave), so we assert fields.
parsed_raw=""
py_exit=0
parsed_raw="$(python3 - "${mcp_out}" 2>&1 <<'PY'
import json, sys

lines = [l for l in open(sys.argv[1], encoding="utf-8").read().splitlines() if l.strip()]
by_id = {}
for i, line in enumerate(lines, 1):
    try:
        msg = json.loads(line)
    except json.JSONDecodeError as e:
        sys.exit(f"stdout line {i} is not valid JSON (banner leak?): {line!r} ({e})")
    if "id" in msg:
        by_id[msg["id"]] = msg

tools = by_id[2]["result"]["tools"]
deploy = next(t for t in tools if t["name"] == "deploy")
props = deploy["inputSchema"]["properties"]
print(props["target"]["description"])
print(props["mode"]["description"])
print(deploy["description"])
PY
)" || py_exit=$?

if [[ ${py_exit} -ne 0 ]]; then
  printf '%s\n' "${parsed_raw}" >&2
  printf 'stdout was:\n%s\n' "$(cat "${mcp_out}")" >&2
  e2e::fail "jaiph mcp tools/list is not valid JSON-RPC"
fi

{
  read -r p_target_desc
  read -r p_mode_desc
  read -r p_tool_desc
} <<< "${parsed_raw}"

e2e::assert_equals "${p_target_desc}" "the deploy target (staging or prod)" "target param carries its # target: description"
e2e::assert_equals "${p_mode_desc}" "fast or safe" "mode param carries its # mode: description"
e2e::assert_equals "${p_tool_desc}" "Deploys the service." "tool description drops the # param: lines"

e2e::section "jaiph mcp warns once per undocumented def; jaiph run does not"

# The startup warning goes to stderr. assert_contains is justified: the operator
# log carries a volatile run id / rundir and an absolute workspace path, so full
# equality is not feasible.
warn_count="$(grep -c 'def "plain" has no description comment' "${mcp_err}" || true)"
e2e::assert_equals "${warn_count}" "1" "jaiph mcp warns exactly once for the undocumented def"

# `jaiph run` needs an `export def main`; give it an undocumented one so the
# "not by jaiph run" assertion is meaningful — run derives no tools, so even an
# undocumented def draws no warning.
e2e::file "entry.jh" <<'EOF'
export def main(x) {
  return x
}
EOF

run_err="${TEST_DIR}/run_stderr.txt"
run_exit=0
jaiph run "${TEST_DIR}/entry.jh" hi >/dev/null 2>"${run_err}" || run_exit=$?
e2e::assert_equals "${run_exit}" "0" "jaiph run exits 0"

if grep -q "has no description comment" "${run_err}"; then
  printf 'jaiph run stderr was:\n%s\n' "$(cat "${run_err}")" >&2
  e2e::fail "jaiph run must not print the undocumented-def warning"
fi
e2e::pass "jaiph run prints no undocumented-def warning"
