#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "typed_records_tour"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

cp "${ROOT_DIR}/e2e/typed_records_tour.jh" "${TEST_DIR}/typed_records_tour.jh"
cp "${ROOT_DIR}/e2e/typed_records_tour.test.jh" "${TEST_DIR}/typed_records_tour.test.jh"

# ── 1. the mocked prompt `returns T` path, via `jaiph test` ────────────────────

e2e::section "A mocked prompt returns T is validated against the named type"

out="$(jaiph test "${TEST_DIR}/typed_records_tour.test.jh" 2>&1)" || {
  printf "%s\n" "${out}" >&2
  e2e::fail "typed_records_tour.test.jh should pass"
}
# assert_contains: the test-runner banner carries nondeterministic timing text.
e2e::assert_contains "${out}" "passed" "the mocked prompt returns T path passes"
e2e::pass "typed_records_tour.test.jh passes"

# ── 2. the deterministic, scripts-only `jaiph run` path ───────────────────────

e2e::section "A run exercises every typed-records feature with scripts only"

e2e::run "typed_records_tour.jh" >/dev/null

# Full .out comparison: the def's stdout is exactly these lines, in order —
# `for` over an array field, `for` over `r.tags ?? []`, a record literal's call
# field, a `: T?` def read with `??`, an optional chain with `??`, an optional
# parameter called with and without it, and canonical JSON (absent note omitted).
e2e::expect_out "typed_records_tour.jh" "main" 'change a.ts
change b.ts
tag x
tag y
built
owner ci
note none
hi Ada
hi world
{"status":"pass","changes":[{"path":"a.ts"},{"path":"b.ts"}],"tags":["x","y"],"meta":{"owner":"ci"}}'
e2e::pass "the run path produces the exact expected tree output"

# The typed channel's route target bound the payload as a record and read a field.
e2e::assert_file_exists "${TEST_DIR}/collected.txt" "typed route target was dispatched"
e2e::assert_equals "$(cat "${TEST_DIR}/collected.txt")" "pass" "typed route target reads the record's enum field"

# The inbox audit copy is canonical JSON with the absent optional fields omitted.
e2e::expect_file "*inbox/001-reports.txt" <<'EOF'
{"status":"pass","changes":[{"path":"a.ts"},{"path":"b.ts"}]}
EOF
e2e::pass "typed channel send widens to canonical JSON in the inbox audit copy"
