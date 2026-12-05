#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "type_decl_returns"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

e2e::section "Named type declarations + prompt returns TypeName"

cp "${ROOT_DIR}/e2e/type_decl_returns.jh" "${TEST_DIR}/type_decl_returns.jh"
cp "${ROOT_DIR}/e2e/type_decl_returns.test.jh" "${TEST_DIR}/type_decl_returns.test.jh"

out="$(jaiph test "${TEST_DIR}/type_decl_returns.test.jh" 2>&1)" || {
  printf "%s\n" "${out}" >&2
  e2e::fail "type_decl_returns.test.jh should pass"
}

# nondeterministic timing/formatting in the test runner banner — substring check
e2e::assert_contains "${out}" "passed" "mocked prompt returns Review binds fields and prints"

e2e::pass "type_decl_returns.test.jh passes (returns Review enum field + nested-record JSON)"

# ── Compile-time rejection: an unknown named type is E_VALIDATE ───────────────

e2e::section "Compile-time rejection: unknown named type in returns"

cat > "${TEST_DIR}/unknown_type.jh" <<'EOF'
export def main() {
  const r = prompt "x" returns Nope
  return "${r}"
}
EOF

out="$(jaiph run "${TEST_DIR}/unknown_type.jh" 2>&1)" && {
  e2e::fail "unknown_type.jh should fail to compile"
}
# nondeterministic error formatting — substring check acceptable
e2e::assert_contains "${out}" "E_VALIDATE" "unknown named type rejected at compile time"
e2e::assert_contains "${out}" "unknown type" "unknown named type names what to change"
