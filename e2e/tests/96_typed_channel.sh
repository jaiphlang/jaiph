#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "typed_channel"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

e2e::section "Typed send delivered to a typed route target with field access"

# Given — a typed channel whose route target binds the payload as a record and
# reads its fields; the audit copy must be canonical JSON.
e2e::file "typed_channel.jh" <<'EOF'
type Finding = { path: string, severity: "low" | "high" }

channel findings: Finding -> analyst

script record_fields = 'printf "%s %s" "$1" "$2" > got.txt'
def analyst(f: Finding, chan, sender) {
  record_fields(f.path, f.severity)
}

export def main() {
  send { path: "src/a.ts", severity: "high" } -> findings
}
EOF

# When
e2e::run "typed_channel.jh" >/dev/null

# Then — the route target read the record's fields, not a re-stringified blob.
e2e::assert_file_exists "${TEST_DIR}/got.txt" "typed route target was dispatched"
e2e::assert_equals "$(cat "${TEST_DIR}/got.txt")" "src/a.ts high" "typed route target reads record fields"

# Then — the inbox audit copy holds canonical JSON (compact, declared field order).
e2e::expect_file "*inbox/001-findings.txt" <<'EOF'
{"path":"src/a.ts","severity":"high"}
EOF

e2e::section "String payload into a typed channel fails validation"

# Given
e2e::file "string_payload.jh" <<'EOF'
type Finding = { path: string, severity: "low" | "high" }

channel findings: Finding -> analyst

def analyst(f: Finding) {
  log "${f.path}"
}

export def main() {
  send "oops" -> findings
}
EOF

# When
str_stderr="$(mktemp)"
set +e
e2e::run "string_payload.jh" >/dev/null 2>"${str_stderr}"
str_exit=$?
set -e
str_err="$(cat "${str_stderr}")"
rm -f "${str_stderr}"

# Then
if [[ ${str_exit} -eq 0 ]]; then
  e2e::fail "string payload into a typed channel should fail validation"
fi
# assert_contains: compiler error stderr includes file paths and line numbers that vary
e2e::assert_contains "${str_err}" \
  'channel "findings" carries Finding, got string; text becomes a record only through a prompt or script that declares returns Finding' \
  "string payload error names the channel type and the hint"

e2e::section "Route target first parameter of a different type fails validation"

# Given
e2e::file "wrong_route.jh" <<'EOF'
type Finding = { path: string }
type Other = { x: string }

channel findings: Finding -> analyst

def analyst(f: Other) {
  log "${f.x}"
}

export def main() {
  send { path: "a" } -> findings
}
EOF

# When
route_stderr="$(mktemp)"
set +e
e2e::run "wrong_route.jh" >/dev/null 2>"${route_stderr}"
route_exit=$?
set -e
route_err="$(cat "${route_stderr}")"
rm -f "${route_stderr}"

# Then
if [[ ${route_exit} -eq 0 ]]; then
  e2e::fail "route target with a mismatched first parameter should fail validation"
fi
# assert_contains: compiler error stderr includes file paths and line numbers that vary
e2e::assert_contains "${route_err}" \
  'route target "analyst" first parameter "f" is Other, but channel "findings" carries Finding' \
  "route mismatch error names the target, parameter, and both types"
