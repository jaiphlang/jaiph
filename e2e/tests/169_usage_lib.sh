#!/usr/bin/env bash

# Contract: the stdlib usage reader (.jaiph/libs/jaiphlang/usage.jh). Its
# tests pass with the stand-in commands granted, and a program that imports
# only usage_types.jh runs with no `env` grant at all, while one that
# imports usage.jh is asked for the reader's keys.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "usage_lib"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

if ! command -v python3 >/dev/null 2>&1; then
  e2e::skip "python3 is required by usage.py"
  exit 0
fi

LIB_DIR="${TEST_DIR}/.jaiph/libs/jaiphlang"
mkdir -p "${LIB_DIR}"
for f in usage.jh usage_types.jh usage.py usage.test.jh; do
  cp "${ROOT_DIR}/.jaiph/libs/jaiphlang/${f}" "${LIB_DIR}/${f}"
done
# The repository copies still say `use KEY …`, which is E_PARSE. Rewrite the
# temporary copies (never the repository files) to the env block it migrates to.
jaiph format "${LIB_DIR}/usage.jh" "${LIB_DIR}/usage.test.jh"

e2e::section "usage.test.jh passes with stand-in commands"

# Given the stand-ins granted as the test file's header shows
standin='bash "$JAIPH_RUN_DIR/../../../usage-standin.sh"'
# When the tests run
test_out="$(
  cd "${TEST_DIR}"
  jaiph test "${LIB_DIR}/usage.test.jh" \
    --env "JAIPH_USAGE_CLAUDE_CMD=${standin}" \
    --env "JAIPH_USAGE_CURSOR_CMD=${standin}" \
    --env JAIPH_USAGE_TIMEOUT=2 2>&1
)"
# Then every case passes
e2e::expect_stdout "${test_out}" <<'EOF'
testing usage.test.jh
  ▸ a full Claude /usage text gives session, week, model weeks and reset times
  ✓ <time>
  ▸ a Claude text with no session line is not logged in and shows its first lines
  ✓ <time>
  ▸ a Claude reading that times out is not logged in and says so
  ✓ <time>
  ▸ a failing Claude command is a result with its exit code and output
  ✓ <time>
  ▸ Cursor is logged in when its models command exits 0
  ✓ <time>
  ▸ Cursor is not logged in when its models command fails
  ✓ <time>
  ▸ Codex without a key is not logged in and makes no request
  ✓ <time>
✓ 7 test(s) passed
EOF

e2e::section "a program that imports only the types needs no grant"

e2e::file "types_only.jh" <<'EOF'
import "jaiphlang/usage_types" as types

export def main() {
  const u: types.Usage = { backend: "codex", logged_in: false, error: "none" }
  return "${u.backend}"
}
EOF

types_out="$(e2e::run "types_only.jh")"
e2e::expect_stdout "${types_out}" <<'EOF'

Jaiph: Running types_only.jh

def main

✓ PASS def main (<time>)

codex
EOF

e2e::section "a program that imports the reader is asked for its keys"

e2e::file "reader.jh" <<'EOF'
import "jaiphlang/usage" as usage

export def main() {
  const u = usage.usage("codex")
  return "${u.logged_in}"
}
EOF

set +e
missing_out="$(e2e::run "reader.jh" 2>&1)"
missing_rc=$?
set -e
if [[ "${missing_rc}" -eq 0 ]]; then
  e2e::fail "reader.jh should not start without its env grants"
fi
# assert_contains: the error names the absolute lib path; the run never
# starts, so there is no tree to compare in full.
e2e::assert_contains "${missing_out}" "E_ENV_MISSING script read" "ungranted reader keys abort with E_ENV_MISSING"
e2e::assert_contains "${missing_out}" "uses OPENAI_API_KEY" "E_ENV_MISSING names a reader key"

e2e::section "the reader reports codex without a key as a result"

granted_out="$(
  env -u OPENAI_API_KEY "$(command -v jaiph)" run "${TEST_DIR}/reader.jh" \
    --env ANTHROPIC_API_KEY= --env CLAUDE_CODE_OAUTH_TOKEN= --env CURSOR_API_KEY= --env OPENAI_API_KEY= \
    --env JAIPH_USAGE_CLAUDE_CMD= --env JAIPH_USAGE_CURSOR_CMD= --env JAIPH_USAGE_TIMEOUT=
)"
e2e::expect_stdout "${granted_out}" <<'EOF'

Jaiph: Running reader.jh

def main
  ▸ def usage (backend="codex")
  ·   ▸ script read (1="codex")
  ·   ✓ script read (<time>)
  ✓ def usage (<time>)
✓ PASS def main (<time>)

false
EOF
