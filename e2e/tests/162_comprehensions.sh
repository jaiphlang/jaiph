#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "comprehensions"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

e2e::section "An async prompt comprehension fans out over a list and joins in input order"

cp "${ROOT_DIR}/e2e/comprehensions.jh" "${TEST_DIR}/comprehensions.jh"
cp "${ROOT_DIR}/e2e/comprehensions.test.jh" "${TEST_DIR}/comprehensions.test.jh"

out="$(jaiph test "${TEST_DIR}/comprehensions.test.jh" 2>&1)" || {
  printf "%s\n" "${out}" >&2
  e2e::fail "comprehensions.test.jh should pass"
}
# assert_contains: the test-runner banner carries nondeterministic timing text.
e2e::assert_contains "${out}" "passed" "async prompt comprehension joins in input order"
e2e::pass "comprehensions.test.jh passes"

e2e::section "A sequential comprehension maps a list and keeps run-tree labels [i]"

cat > "${TEST_DIR}/seq.jh" <<'EOF'
script mark = 'printf %s "$1"'
export def main() {
  const xs = [{ n: "a", kind: "src" }, { n: "b", kind: "doc" }, { n: "c", kind: "src" }]
  const out = [mark(x.n) for x in xs if x.kind == "src"]
  log "got=${out}"
}
EOF

e2e::run "seq.jh" >/dev/null
# Full .out comparison: the def's stdout is exactly the one logged line.
e2e::expect_out "seq.jh" "main" 'got=["a","c"]'
# The filtered-out element [1] runs no step; [0] and [2] each run one (brackets -> _).
dir="$(e2e::run_dir "seq.jh")"
[[ -n "$(find "${dir}" -name '*script___0_.out' -print -quit)" ]] || e2e::fail "missing [0] element step"
[[ -n "$(find "${dir}" -name '*script___2_.out' -print -quit)" ]] || e2e::fail "missing [2] element step"
[[ -z "$(find "${dir}" -name '*script___1_.out' -print -quit)" ]] || e2e::fail "filtered-out [1] should run no step"
e2e::pass "a filtered sequential comprehension maps the list and labels element steps [i]"

e2e::section "Numeric if comparisons, .length, a numeric filter, and a string comprehension"

cat > "${TEST_DIR}/numcmp.jh" <<'EOF'
export def main() {
  const xs = [{ n: 1, tag: "a" }, { n: 2, tag: "b" }, { n: 3, tag: "c" }]
  const big = [x.tag for x in xs if x.n >= 2]
  const score: number = 5
  if score < 7 {
    log "low"
  }
  if xs.length > 0 {
    log "nonempty"
  }
  log "big=${big}"
  log "joined=${[x.tag for x in xs if x.n >= 2].join("|")}"
}
EOF

e2e::run "numcmp.jh" >/dev/null
# Full .out comparison: the four log lines in order, with the numeric filter and the
# `${[ … ].join("|")}` string comprehension evaluated through the runtime.
e2e::expect_out "numcmp.jh" "main" "$(printf 'low\nnonempty\nbig=["b","c"]\njoined=b|c')"
e2e::pass "numeric comparisons and a string comprehension evaluate through the runtime"
