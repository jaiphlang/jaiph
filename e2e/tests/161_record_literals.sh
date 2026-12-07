#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "record_literals"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

e2e::section "A record literal with a prompt field and a script field passes to a script as canonical JSON"

cp "${ROOT_DIR}/e2e/record_literals.jh" "${TEST_DIR}/record_literals.jh"
cp "${ROOT_DIR}/e2e/record_literals.test.jh" "${TEST_DIR}/record_literals.test.jh"

out="$(jaiph test "${TEST_DIR}/record_literals.test.jh" 2>&1)" || {
  printf "%s\n" "${out}" >&2
  e2e::fail "record_literals.test.jh should pass"
}
# assert_contains: the test-runner banner carries nondeterministic timing text.
e2e::assert_contains "${out}" "passed" "prompt + script fields widen to canonical JSON"
e2e::pass "record_literals.test.jh passes"

e2e::section "A run builds a data literal and passes it to a script as canonical JSON"

e2e::run "record_literals.jh" >/dev/null
# Full .out comparison: the def's stdout is exactly the one logged line.
e2e::expect_out "record_literals.jh" "main" 'received: {"label":"built","count":2,"items":["a","b"]}'
e2e::pass "data record literal widens to canonical JSON for a script argument"

e2e::section "A record literal with async fields fans out and joins before the literal is built"

cat > "${TEST_DIR}/async_fields.jh" <<'EOF'
script a_s = 'printf A'
script b_s = 'printf B'
export def main() {
  const r = { a: async a_s(), b: async b_s() }
  log "joined: ${r.a}${r.b}"
}
EOF

e2e::run "async_fields.jh" >/dev/null
# Full .out comparison: the def's stdout is exactly the one logged line.
e2e::expect_out "async_fields.jh" "main" 'joined: AB'
# One child step per async field, each labelled with its field path (`r.a` / `r.b`).
dir="$(e2e::run_dir "async_fields.jh")"
[[ -n "$(find "${dir}" -name '*script__r.a.out' -print -quit)" ]] || e2e::fail "missing r.a async child step"
[[ -n "$(find "${dir}" -name '*script__r.b.out' -print -quit)" ]] || e2e::fail "missing r.b async child step"
e2e::pass "async record-literal fields join into a canonical record and label their child steps"
