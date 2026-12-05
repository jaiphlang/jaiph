#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "for_arrays"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

cp "${ROOT_DIR}/e2e/for_arrays.jh" "${TEST_DIR}/for_arrays.jh"
cp "${ROOT_DIR}/e2e/for_arrays.test.jh" "${TEST_DIR}/for_arrays.test.jh"

# ── 1. `for` over a mocked prompt's array field ───────────────────────────────

e2e::section "for iterates r.changes from a mocked prompt"

out="$(jaiph test "${TEST_DIR}/for_arrays.test.jh" 2>&1)" || {
  printf "%s\n" "${out}" >&2
  e2e::fail "for_arrays.test.jh should pass"
}
# assert_contains: the test-runner banner carries nondeterministic timing text.
e2e::assert_contains "${out}" "passed" "for over a prompt's array field iterates each element"
e2e::pass "for_arrays.test.jh passes"

# ── 2. full-output check: `for` over an array literal logs a field per element ─

e2e::section "A run iterates an array literal and logs a field per element in order"

e2e::run "for_arrays.jh" >/dev/null
# Full .out comparison: the def's stdout is exactly the two logged lines, in order.
e2e::expect_out "for_arrays.jh" "main" "change a.ts: first
change b.ts: second"
e2e::pass "for over an array literal preserves element order"
