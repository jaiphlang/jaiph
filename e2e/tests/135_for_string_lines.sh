#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "for_string_rejected"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

# `for` iterates typed arrays only. A string is always a string: there is no line
# iteration. Compiling a `for` over a string must fail with the arrays-only error.

e2e::section "for over a string variable is rejected at compile time"

e2e::file "for_string.jh" <<'EOF'
export def main() {
  const paths = """
docs/a.md
docs/b.md
"""
  for path in paths {
    log "${path}"
  }
}
EOF

compile_exit=0
jaiph compile "${TEST_DIR}/for_string.jh" 2>/dev/null || compile_exit=$?
e2e::assert_equals "${compile_exit}" "1" "compile exits 1 on for over a string"

out="$(jaiph compile --json "${TEST_DIR}/for_string.jh" 2>/dev/null || true)"
# assert_contains: the JSON carries a file field with the absolute temp path (nondeterministic).
e2e::assert_contains "${out}" "E_VALIDATE" "for over a string is E_VALIDATE"
e2e::assert_contains "${out}" 'for iterates arrays only; \"paths\" is a string' "arrays-only message names the source"
e2e::assert_contains "${out}" "declare returns { items: [string] } and iterate that" "message points at the JSON-list migration"
e2e::pass "for over a string fails to compile with the arrays-only error"

e2e::section "for over an untyped parameter is rejected too"

e2e::file "for_param.jh" <<'EOF'
export def main(items) {
  for x in items {
    log "${x}"
  }
}
EOF

compile_exit=0
jaiph compile "${TEST_DIR}/for_param.jh" 2>/dev/null || compile_exit=$?
e2e::assert_equals "${compile_exit}" "1" "compile exits 1 on for over an untyped param"

out2="$(jaiph compile --json "${TEST_DIR}/for_param.jh" 2>/dev/null || true)"
# assert_contains: the JSON carries a file field with the absolute temp path (nondeterministic).
e2e::assert_contains "${out2}" 'for iterates arrays only; \"items\" is a string' "untyped param is a string source"
e2e::pass "for over an untyped parameter fails to compile"
