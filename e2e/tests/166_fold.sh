#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "fold"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

e2e::section "A postfix fold builds a rolling summary over three chunks with a mocked prompt"

cp "${ROOT_DIR}/e2e/fold.jh" "${TEST_DIR}/fold.jh"
cp "${ROOT_DIR}/e2e/fold.test.jh" "${TEST_DIR}/fold.test.jh"

out="$(jaiph test "${TEST_DIR}/fold.test.jh" 2>&1)" || {
  printf "%s\n" "${out}" >&2
  e2e::fail "fold.test.jh should pass"
}
# assert_contains: the test-runner banner carries nondeterministic timing text.
e2e::assert_contains "${out}" "passed" "the rolling-summary fold passes with the mocked prompt"
e2e::pass "fold.test.jh passes"

e2e::section "A fold runs each round sequentially, labelling its step [i]"

cat > "${TEST_DIR}/seq.jh" <<'EOF'
script mark = 'printf %s "$1"'
export def main() {
  const xs = [{ n: "a" }, { n: "b" }, { n: "c" }]
  const chain = xs fold (acc: string = "", x) {
    const s = mark(x.n)
    return "${acc}${s}"
  }
  log "got=${chain}"
}
EOF

e2e::run "seq.jh" >/dev/null
# Full .out comparison: the def's stdout is exactly the one logged line.
e2e::expect_out "seq.jh" "main" 'got=abc'
# Each round runs one step, labelled [0] / [1] / [2] (brackets -> _ in the filename).
dir="$(e2e::run_dir "seq.jh")"
[[ -n "$(find "${dir}" -name '*script___0_.out' -print -quit)" ]] || e2e::fail "missing [0] round step"
[[ -n "$(find "${dir}" -name '*script___1_.out' -print -quit)" ]] || e2e::fail "missing [1] round step"
[[ -n "$(find "${dir}" -name '*script___2_.out' -print -quit)" ]] || e2e::fail "missing [2] round step"
e2e::pass "a sequential fold accumulates in order and labels each round [i]"
