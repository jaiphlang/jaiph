#!/usr/bin/env bash
#
# serve — static token in a configurable header (`--token-header` /
# `JAIPH_SERVE_TOKEN_HEADER`) through the real `jaiph` entrypoint:
#   - startup errors (OIDC mode, no token, forbidden or invalid name) are one
#     sentence on stderr and exit 1, before any socket is opened;
#   - a live server accepts the token in the named header and in
#     `Authorization: Bearer`, refuses a wrong value with 401, and never writes
#     the token value to its stderr log.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "serve_token_header"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

if ! command -v curl >/dev/null 2>&1; then
  e2e::fail "curl required for HTTP e2e"
fi

e2e::file "tools.jh" <<'EOF'
# Greets the given name.
export def greet(name) {
  return "hello ${name}"
}
EOF

e2e::section "jaiph serve --token-header startup errors"

startup_err() {
  local out
  set +e
  out="$(env "$@" jaiph serve --port 0 "${TEST_DIR}/tools.jh" 2>&1 >/dev/null)"
  local code=$?
  set -e
  printf '%s\nexit=%s' "${out}" "${code}"
}

e2e::assert_equals \
  "$(startup_err JAIPH_SERVE_TOKEN_HEADER=X-Jaiph-Token)" \
  "jaiph serve: JAIPH_SERVE_TOKEN_HEADER requires JAIPH_SERVE_TOKEN to be set
exit=1" \
  "token header without a token is a startup error"

e2e::assert_equals \
  "$(startup_err JAIPH_SERVE_TOKEN=s3cret JAIPH_SERVE_TOKEN_HEADER=X-Jaiph-Token \
      JAIPH_SERVE_OIDC_ISSUER=https://issuer.example JAIPH_SERVE_OIDC_AUDIENCE=jaiph)" \
  "jaiph serve: JAIPH_SERVE_TOKEN_HEADER applies only to the static JAIPH_SERVE_TOKEN mode, not to OIDC
exit=1" \
  "token header with OIDC is a startup error"

e2e::assert_equals \
  "$(startup_err JAIPH_SERVE_TOKEN=s3cret JAIPH_SERVE_TOKEN_HEADER=Cookie)" \
  "jaiph serve: JAIPH_SERVE_TOKEN_HEADER \"Cookie\" must be a valid HTTP header name other than Authorization, Cookie, or Host
exit=1" \
  "a forbidden token header name is a startup error"

e2e::assert_equals \
  "$(startup_err JAIPH_SERVE_TOKEN=s3cret 'JAIPH_SERVE_TOKEN_HEADER=X Bad')" \
  "jaiph serve: JAIPH_SERVE_TOKEN_HEADER \"X Bad\" must be a valid HTTP header name other than Authorization, Cookie, or Host
exit=1" \
  "an invalid token header name is a startup error"

e2e::section "jaiph serve accepts the static token in the configured header"

secret="e2e-header-secret-7f3a9c"
serve_err="${TEST_DIR}/serve_stderr.txt"
: >"${serve_err}"

JAIPH_SERVE_TOKEN="${secret}" jaiph serve --port 0 --token-header X-Jaiph-Token \
  "${TEST_DIR}/tools.jh" >/dev/null 2>"${serve_err}" &
E2E_SERVER_PID="$!"

port=""
for _ in $(seq 1 50); do
  port="$(sed -nE 's#.*listening on http://[^:]+:([0-9]+).*#\1#p' "${serve_err}" | head -1)"
  if [[ -n "${port}" ]]; then
    break
  fi
  sleep 0.2
done
if [[ -z "${port}" ]]; then
  printf 'serve stderr:\n%s\n' "$(cat "${serve_err}")" >&2
  e2e::fail "jaiph serve did not print a listen URL"
fi
base="http://127.0.0.1:${port}"

code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

e2e::assert_equals "$(code -H "X-Jaiph-Token: ${secret}" "${base}/defs")" "200" \
  "GET /defs with the token in X-Jaiph-Token is 200"
e2e::assert_equals "$(code -H "Authorization: Bearer ${secret}" "${base}/defs")" "200" \
  "GET /defs with Authorization: Bearer still works"
e2e::assert_equals "$(code -H "X-Jaiph-Token: wrong-${secret}" "${base}/defs")" "401" \
  "a wrong token in X-Jaiph-Token is 401"
e2e::assert_equals "$(code "${base}/defs")" "401" \
  "no credential is 401"
e2e::assert_equals "$(code -X POST -H 'content-type: application/json' -H "X-Jaiph-Token: ${secret}" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' "${base}/mcp")" "200" \
  "POST /mcp with the token in X-Jaiph-Token is 200"

greet="$(curl -s -X POST -H 'content-type: application/json' -H "X-Jaiph-Token: ${secret}" \
  -d '{"name":"hdr"}' "${base}/greet?wait=true")"
e2e::assert_equals \
  "$(printf '%s' "${greet}" | sed -nE 's#.*"result_text":"([^"]*)".*#\1#p')" \
  "hello hdr" \
  "a run started with the header credential succeeds"

kill "${E2E_SERVER_PID}" 2>/dev/null || true
wait "${E2E_SERVER_PID}" 2>/dev/null || true
E2E_SERVER_PID=""

# Full equality is not feasible: the stderr log carries timings, ports, and run
# ids. The contract is an absence: the token value never reaches the log.
if grep -q "${secret}" "${serve_err}"; then
  printf 'serve stderr:\n%s\n' "$(cat "${serve_err}")" >&2
  e2e::fail "the token value appeared in the serve log"
fi
e2e::pass "the token value never appears in the serve log"
# assert_contains: the auth-mode line sits among volatile startup lines.
e2e::assert_contains "$(cat "${serve_err}")" \
  "jaiph serve: auth mode static (token also accepted in header x-jaiph-token);" \
  "the startup banner names the header, not its value"
