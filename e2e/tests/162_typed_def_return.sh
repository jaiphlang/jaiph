#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "typed_def_return"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

e2e::section "A typed def returns a record from a prompt; a caller reads its fields"

cp "${ROOT_DIR}/e2e/typed_def_return.jh" "${TEST_DIR}/typed_def_return.jh"
cp "${ROOT_DIR}/e2e/typed_def_return.test.jh" "${TEST_DIR}/typed_def_return.test.jh"

out="$(jaiph test "${TEST_DIR}/typed_def_return.test.jh" 2>&1)" || {
  printf "%s\n" "${out}" >&2
  e2e::fail "typed_def_return.test.jh should pass"
}
# assert_contains: the test-runner banner carries nondeterministic timing text.
e2e::assert_contains "${out}" "passed" "typed def return chains prompt -> def -> field -> script"
e2e::pass "typed_def_return.test.jh passes"

e2e::section "A string return for a record type is rejected at compile time"

e2e::file "bad_def_return.jh" <<'EOF'
type Review = { status: "approve" | "reject", note: string }

export def main(diff): Review {
  return "nope"
}
EOF

if out="$(jaiph compile "${TEST_DIR}/bad_def_return.jh" 2>&1)"; then
  printf "%s\n" "${out}" >&2
  e2e::fail "bad_def_return.jh should fail to compile"
fi
# assert_contains: compile emits path:line:col and nondeterministic tail; the
# declaration-naming message is the stable part.
e2e::assert_contains "${out}" 'def "main" returns Review, got string' \
  "string return names the def and type"
e2e::pass "typed def string-return rejection"

e2e::section "A typed def that can finish without returning is rejected"

e2e::file "missing_return.jh" <<'EOF'
type Review = { status: "approve" | "reject", note: string }

export def main(diff): Review {
  if diff == "x" {
    return { status: "approve", note: "a" }
  }
}
EOF

if out="$(jaiph compile "${TEST_DIR}/missing_return.jh" 2>&1)"; then
  printf "%s\n" "${out}" >&2
  e2e::fail "missing_return.jh should fail to compile"
fi
e2e::assert_contains "${out}" 'def "main" declares : Review but can finish without returning one' \
  "definite-return check names the def and type"
e2e::pass "typed def definite-return rejection"

e2e::section "A mock def returns number / boolean literals, checked against the real def"

e2e::file "flags.jh" <<'EOF2'
type Stat = { ok: boolean, n: number }

export def flag(): boolean {
  return true
}

export def count(): number {
  return 1
}

export def stat(): Stat {
  return { ok: false, n: 0 }
}

export def report() {
  const f = flag()
  const c = count()
  const s = stat()
  return "${f} ${c} ${s.ok} ${s.n} ${s}"
}
EOF2

e2e::file "flags.test.jh" <<'EOF2'
import "flags.jh" as m

test "mocks return typed literals" {
  mock def m.flag() {
    return false
  }
  mock def m.count() {
    return 3
  }
  mock def m.stat() {
    return { ok: true, n: 2 }
  }
  const out = m.report()
  expect_equal out "false 3 true 2 {\"ok\":true,\"n\":2}"
}
EOF2

out="$(jaiph test "${TEST_DIR}/flags.test.jh" 2>&1)" || {
  printf "%s\n" "${out}" >&2
  e2e::fail "flags.test.jh should pass"
}
e2e::expect_stdout "${out}" <<'EOF2'
testing flags.test.jh
  ▸ mocks return typed literals
  ✓ <time>
✓ 1 test(s) passed
EOF2

e2e::file "bad_flags.test.jh" <<'EOF2'
import "flags.jh" as m

test "string for boolean" {
  mock def m.flag() {
    return "x"
  }
  const out = m.report()
}
EOF2

if out="$(jaiph test "${TEST_DIR}/bad_flags.test.jh" 2>&1)"; then
  printf "%s\n" "${out}" >&2
  e2e::fail "bad_flags.test.jh should fail to compile"
fi
e2e::assert_equals "${out}" "${TEST_DIR}/bad_flags.test.jh:5:5 E_VALIDATE def \"m.flag\" returns boolean: expected boolean, got string" \
  "a mock returning a string for : boolean is E_VALIDATE"
