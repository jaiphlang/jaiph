#!/usr/bin/env bash
#
# param defaults — `name: T = default` across the three entry transports
# =====================================================================
# A defaulted parameter is an optional entry slot: an omitted argument takes the
# default; an explicit "" is a present empty string. Covered through the real
# `jaiph` entrypoint for `jaiph run`, `jaiph mcp` (tools/list default + tools/call
# omitted), and `jaiph serve` (OpenAPI default + REST omitted).

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "param_defaults"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

if ! command -v python3 >/dev/null 2>&1; then
  e2e::fail "python3 required for JSON validation"
fi
if ! command -v curl >/dev/null 2>&1; then
  e2e::fail "curl required for HTTP e2e"
fi

e2e::file "greet.jh" <<'EOF'
# Greets someone, defaulting the name.
# name: who to greet
export def greet(name: string = "world") {
  return "hello ${name}"
}

# The jaiph run entry carries its own default (MCP/serve skip main).
export def main(name: string = "world") {
  return greet(name)
}
EOF

e2e::section "jaiph run: an omitted argument takes the default, an explicit \"\" is a present empty string"

e2e::run "greet.jh" >/dev/null
# Full return-value comparison: the def returns exactly the one string.
e2e::expect_run_file "greet.jh" "return_value.txt" 'hello world'

rm -rf "${TEST_DIR}/runs_empty"
JAIPH_RUNS_DIR="${TEST_DIR}/runs_empty" jaiph run "${TEST_DIR}/greet.jh" '' >/dev/null 2>&1 \
  || e2e::fail "an explicit empty-string argument should exit 0"
run_dir="$(e2e::run_dir_at "${TEST_DIR}/runs_empty" "greet.jh")"
e2e::assert_equals "$(<"${run_dir}return_value.txt")" "hello " \
  'an explicit "" binds a present empty string, not the default'
e2e::pass "jaiph run omitted + empty-string"

e2e::section "jaiph mcp: tools/list advertises the default and omits it from required; tools/call applies it"

mcp_out="${TEST_DIR}/mcp_stdout.txt"
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"greet","arguments":{}}}' \
  | jaiph mcp "${TEST_DIR}/greet.jh" >"${mcp_out}" 2>/dev/null || e2e::fail "jaiph mcp exits 0 on stdin close"

mcp_fields="$(python3 -c '
import json, sys
by_id = {}
for line in open(sys.argv[1]):
    line = line.strip()
    if not line:
        continue
    m = json.loads(line)
    by_id[m.get("id")] = m
schema = by_id[2]["result"]["tools"][0]["inputSchema"]
print(schema["properties"]["name"].get("default"))
print("yes" if "name" in schema.get("required", []) else "no")
call = by_id[3]["result"]
print(call["content"][0]["text"])
print(call.get("isError"))
' "${mcp_out}")"
{
  read -r p_default
  read -r p_required
  read -r p_call_text
  read -r p_call_err
} <<< "${mcp_fields}"
e2e::assert_equals "${p_default}" "world" "tools/list advertises the parameter default"
e2e::assert_equals "${p_required}" "no" "a defaulted parameter is not in required"
e2e::assert_equals "${p_call_text}" "hello world" "tools/call with the parameter omitted applies the default"
e2e::assert_equals "${p_call_err}" "False" "the omitted-parameter call succeeds"
e2e::pass "jaiph mcp default + omitted call"

e2e::section "jaiph serve: OpenAPI advertises the default; a REST run with the parameter omitted applies it"

serve_err="${TEST_DIR}/serve_stderr.txt"
: >"${serve_err}"
jaiph serve --port 0 "${TEST_DIR}/greet.jh" >/dev/null 2>"${serve_err}" &
E2E_SERVER_PID="$!"

port=""
for _ in $(seq 1 50); do
  port="$(sed -nE 's#.*listening on http://[^:]+:([0-9]+).*#\1#p' "${serve_err}" | head -1)"
  if [[ -n "${port}" ]]; then
    break
  fi
  sleep 0.2
done
[[ -n "${port}" ]] || { cat "${serve_err}" >&2; e2e::fail "jaiph serve did not print a listen URL"; }
base="http://127.0.0.1:${port}"

openapi_fields="$(curl -s "${base}/openapi.json" | python3 -c '
import json, sys
d = json.load(sys.stdin)
schema = d["paths"]["/greet"]["post"]["requestBody"]["content"]["application/json"]["schema"]
print(schema["properties"]["name"].get("default"))
print("yes" if "name" in schema.get("required", []) else "no")
')"
{
  read -r o_default
  read -r o_required
} <<< "${openapi_fields}"
e2e::assert_equals "${o_default}" "world" "OpenAPI advertises the parameter default"
e2e::assert_equals "${o_required}" "no" "OpenAPI leaves the defaulted parameter out of required"

run_fields="$(curl -s -X POST "${base}/greet?wait=true" \
  -H 'content-type: application/json' -d '{}' | python3 -c '
import json, sys
d = json.load(sys.stdin)
print(d["status"])
print(d["result_text"])
')"
{
  read -r r_status
  read -r r_text
} <<< "${run_fields}"
e2e::assert_equals "${r_status}" "succeeded" "a REST run with the parameter omitted succeeds"
e2e::assert_equals "${r_text}" "hello world" "the omitted parameter binds its default"
e2e::pass "jaiph serve OpenAPI default + omitted REST run"
