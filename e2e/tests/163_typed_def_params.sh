#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "typed_def_params"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

e2e::file "typed_params.jh" <<'EOF'
type Review = {
  status: "approve" | "reject",
  changes: [string],
}

def apply(r: Review, note) {
  log "applied ${r.status}: ${r.changes} (${note})"
}

export def main(r: Review) {
  apply(r, "done")
}
EOF

e2e::section "jaiph run parses a valid typed entry argument and runs the body"

rm -rf "${TEST_DIR}/runs_ok"
JAIPH_RUNS_DIR="${TEST_DIR}/runs_ok" jaiph run "${TEST_DIR}/typed_params.jh" \
  '{"status":"approve","changes":["a.ts","b.ts"]}' >/dev/null 2>&1 \
  || e2e::fail "valid typed argument should exit 0"

run_dir="$(e2e::run_dir_at "${TEST_DIR}/runs_ok" "typed_params.jh")"
summary="$(<"${run_dir}run_summary.jsonl")"
# assert_contains: run_summary.jsonl is variable-length with timestamps, and the
# message is JSON-escaped inside it.
e2e::assert_contains "${summary}" 'applied approve: [\"a.ts\",\"b.ts\"] (done)' \
  "record parameter field access runs and widens the array to canonical JSON"
e2e::pass "valid typed entry argument"

e2e::section "jaiph run fails a malformed typed entry argument with a non-zero exit"

rm -rf "${TEST_DIR}/runs_bad"
err_file="${TEST_DIR}/bad.out"
if JAIPH_RUNS_DIR="${TEST_DIR}/runs_bad" jaiph run "${TEST_DIR}/typed_params.jh" 'nope' \
  >"${err_file}" 2>&1; then
  e2e::fail "malformed typed argument should exit non-zero"
fi
# assert_contains: the run tree / failure summary carries nondeterministic timing;
# the parameter-naming LOGERR line is the stable part.
e2e::assert_contains "$(<"${err_file}")" 'argument "r":' \
  "malformed typed argument names the parameter"
# The failure summary must not contradict the argument message with the
# "no error output" hint — a typed-entry-arg failure reported the real reason.
if grep -q "no error output" "${err_file}"; then
  printf "%s\n" "$(<"${err_file}")" >&2
  e2e::fail "typed-entry-arg failure must not print the 'no error output' hint"
fi
e2e::pass "malformed typed entry argument rejected"

e2e::section "A string call-site argument for a record parameter is a compile error"

e2e::file "bad_call.jh" <<'EOF'
type Review = { status: "approve" | "reject", changes: [string] }

def apply(r: Review) {
  log "${r.status}"
}

export def main(d) {
  apply("hello")
}
EOF

if out="$(jaiph compile "${TEST_DIR}/bad_call.jh" 2>&1)"; then
  printf "%s\n" "${out}" >&2
  e2e::fail "bad_call.jh should fail to compile"
fi
# assert_contains: compile emits path:line:col; the argument-naming message is stable.
e2e::assert_contains "${out}" 'argument "r" of "apply" is Review, got string' \
  "string argument for a record parameter names the argument and type"
e2e::pass "string call-site argument rejection"
