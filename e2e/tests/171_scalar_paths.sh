#!/usr/bin/env bash
#
# scalar paths — a number / boolean keeps its JSON type through a def
# ===================================================================
# One program returns a record built from typed parameters, a typed def call, an
# optional parameter's `??` default, and a forced `async` call. The returned JSON
# must hold numbers and booleans (not strings) through `jaiph run`
# (return_value.txt), `jaiph serve` (result_json), and `jaiph mcp`
# (structuredContent); a `string` parameter holding "3" stays a string.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "scalar_paths"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

if ! command -v python3 >/dev/null 2>&1; then
  e2e::fail "python3 required for JSON validation"
fi
if ! command -v curl >/dev/null 2>&1; then
  e2e::fail "curl required for HTTP e2e"
fi

e2e::file "stats.jh" <<'EOF'
type Stats = { count: number, ok: boolean, label: string, xs: [number] }

def id(x: number): number {
  return x
}

# Builds stats from typed inputs.
export def stats(n: number, ok: boolean, label: string, extra: number?): Stats {
  const doubled = id(n)
  const e = extra ?? -1
  const h = async id(n)
  return { count: doubled, ok: ok, label: label, xs: [e, h] }
}

export def main(n: number, ok: boolean, label: string): Stats {
  return stats(n, ok, label)
}
EOF

EXPECTED='{"count":3,"ok":true,"label":"3","xs":[-1,3]}'

e2e::section "jaiph run: the returned record keeps numbers and booleans"

e2e::run "stats.jh" 3 true 3 >/dev/null
e2e::expect_run_file "stats.jh" "return_value.txt" "${EXPECTED}"
e2e::pass "jaiph run return_value.txt"

e2e::section "jaiph serve: result_json keeps numbers and booleans"

serve_err="${TEST_DIR}/serve_stderr.txt"
: >"${serve_err}"
jaiph serve --port 0 "${TEST_DIR}/stats.jh" >/dev/null 2>"${serve_err}" &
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

run_json="$(curl -s -X POST "http://127.0.0.1:${port}/stats?wait=true" \
  -H 'content-type: application/json' -d '{"n":3,"ok":true,"label":"3"}')"
serve_status="$(printf '%s' "${run_json}" | python3 -c 'import json, sys; print(json.load(sys.stdin)["status"])')"
e2e::assert_equals "${serve_status}" "succeeded" "the serve run succeeds"
# Re-serialized compactly (key order kept): a number or boolean that arrived as
# a string would print quoted here.
serve_result="$(printf '%s' "${run_json}" | python3 -c 'import json, sys; print(json.dumps(json.load(sys.stdin)["result_json"], separators=(",", ":")))')"
e2e::assert_equals "${serve_result}" "${EXPECTED}" "serve result_json holds numbers and booleans"
e2e::pass "jaiph serve result_json"

e2e::section "jaiph mcp: structuredContent keeps numbers and booleans"

mcp_out="${TEST_DIR}/mcp_stdout.txt"
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"stats","arguments":{"n":3,"ok":true,"label":"3"}}}' \
  | jaiph mcp "${TEST_DIR}/stats.jh" >"${mcp_out}" 2>/dev/null || e2e::fail "jaiph mcp exits 0 on stdin close"

mcp_result="$(python3 -c '
import json, sys
for line in open(sys.argv[1]):
    line = line.strip()
    if line:
        m = json.loads(line)
        if m.get("id") == 2:
            print(json.dumps(m["result"]["structuredContent"], separators=(",", ":")))
' "${mcp_out}")"
e2e::assert_equals "${mcp_result}" "${EXPECTED}" "mcp structuredContent holds numbers and booleans"
mcp_text="$(python3 -c '
import json, sys
for line in open(sys.argv[1]):
    line = line.strip()
    if line:
        m = json.loads(line)
        if m.get("id") == 2:
            print(m["result"]["content"][0]["text"])
' "${mcp_out}")"
e2e::assert_equals "${mcp_text}" "${EXPECTED}" "mcp text block is the same canonical JSON"
e2e::pass "jaiph mcp structuredContent"
