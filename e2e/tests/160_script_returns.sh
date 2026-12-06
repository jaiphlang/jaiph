#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "script_returns"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

e2e::section "A typed script binds its JSON stdout as a record"

cp "${ROOT_DIR}/e2e/script_returns.jh" "${TEST_DIR}/script_returns.jh"
cp "${ROOT_DIR}/e2e/script_returns.test.jh" "${TEST_DIR}/script_returns.test.jh"

out="$(jaiph test "${TEST_DIR}/script_returns.test.jh" 2>&1)" || {
  printf "%s\n" "${out}" >&2
  e2e::fail "script_returns.test.jh should pass"
}
# assert_contains: the test-runner banner carries nondeterministic timing text.
e2e::assert_contains "${out}" "passed" "typed script nested field + canonical JSON"
e2e::pass "script_returns.test.jh passes"

e2e::section "A run logs a nested field read from the parsed record"

e2e::run "script_returns.jh" >/dev/null
# Full .out comparison: the def's stdout is exactly the one logged line.
e2e::expect_out "script_returns.jh" "main" "tag=prod"

e2e::section "Invalid JSON fails the step with a naming message"

e2e::file "bad_returns.jh" <<'EOF'
type Config = { name: string }

script bad = 'printf "%s" "not json"' returns Config

export def main() {
  const c = bad()
  return "${c}"
}
EOF

if out="$(jaiph run "${TEST_DIR}/bad_returns.jh" 2>&1)"; then
  printf "%s\n" "${out}" >&2
  e2e::fail "bad_returns.jh should fail at runtime"
fi
# assert_contains: the run's failure banner carries nondeterministic paths/timing
# and the parser's own message tail; the declaration-naming prefix is stable.
e2e::assert_contains "${out}" 'script "bad" returns Config: not valid JSON' \
  "invalid JSON names the declaration and does not extract"
e2e::pass "typed script invalid-JSON failure"

e2e::section "A shape mismatch names the nested JSON path"

e2e::file "mismatch_returns.jh" <<'EOF'
type Config = { name: string, port: number }

script bad = 'printf "%s" "{\"name\":\"api\",\"port\":\"nope\"}"' returns Config

export def main() {
  const c = bad()
  return "${c}"
}
EOF

if out="$(jaiph run "${TEST_DIR}/mismatch_returns.jh" 2>&1)"; then
  printf "%s\n" "${out}" >&2
  e2e::fail "mismatch_returns.jh should fail at runtime"
fi
e2e::assert_contains "${out}" 'script "bad" returns Config: port expected number, got string' \
  "shape mismatch names the nested JSON path"
e2e::pass "typed script shape-mismatch failure"

e2e::section "A typed-result failure is readable in the catch binding"

e2e::file "catch_returns.jh" <<'EOF'
type R = { list: [{ path: string }] }

script bad = 'echo "{\"list\":[{\"path\":3}]}"' returns R

export def main() {
  bad() catch (e) { return "${e}" }
}
EOF

e2e::run "catch_returns.jh" >/dev/null
# Full return_value comparison: the catch binding is the failed step's merged
# stdout then stderr, so it holds the script's raw JSON output followed by the
# returns-check message appended as the last line of the stderr part.
e2e::expect_run_file "catch_returns.jh" "return_value.txt" '{"list":[{"path":3}]}
script "bad" returns R: list[0].path expected string, got number'
e2e::pass "catch binding carries the raw output and the returns-check message"
