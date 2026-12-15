#!/usr/bin/env bash

# Contract: check-ci re-runs a CI run that failed with no failed step (runner
# lost, job not acquired, cancelled, stale) instead of reporting it. Such a
# failure has no code to fix, so gh_ci_passes.jh must not hand it to the agent.
# A run with a failed step is reported at once, and the re-runs stop at
# GH_ACTIONS_INFRA_RERUNS.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/e2e/lib/common.sh"
trap e2e::cleanup EXIT

e2e::prepare_test_env "gh_actions_runner_rerun"
TEST_DIR="${JAIPH_E2E_TEST_DIR}"

if ! command -v jq >/dev/null 2>&1; then
  e2e::skip "jq is required by gh_actions.sh"
  exit 0
fi

# Fake gh. The run's state lives in $GH_FAKE_DIR: `conclusion` is the first
# attempt's result, `jobs.json` its jobs, `after_rerun` what each re-run ends
# with, `attempt` the current attempt, and `reruns` logs each `gh run rerun`.
cat >"${JAIPH_E2E_BIN_DIR}/gh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
d="${GH_FAKE_DIR:?}"
attempt="$(cat "$d/attempt")"
if [ "$attempt" -eq 1 ]; then
  conclusion="$(cat "$d/conclusion")"
else
  conclusion="$(cat "$d/after_rerun")"
fi
url="https://github.com/jaiphlang/jaiph/actions/runs/42"
case "$1 $2" in
  "run list")
    printf '[{"databaseId":42,"status":"completed","conclusion":"%s","url":"%s","headBranch":"nightly","headSha":"abc123def","createdAt":"2026-12-15T10:00:00Z"}]\n' "$conclusion" "$url"
    ;;
  "run rerun")
    echo "$*" >>"$d/reruns"
    echo $((attempt + 1)) >"$d/attempt"
    ;;
  "run view")
    case "$*" in
      *"--json jobs"*) cat "$d/jobs.json" ;;
      *"--json attempt "*|*"--json attempt") echo "$attempt" ;;
      *"--json status,conclusion,url,attempt"*)
        printf '{"status":"completed","conclusion":"%s","url":"%s","attempt":%s}\n' "$conclusion" "$url" "$attempt"
        ;;
      *"--log-failed"*) echo "Process completed with exit code 1." ;;
      *) echo "X CI run 42 $conclusion" ;;
    esac
    ;;
  *)
    echo "unexpected gh args: $*" >&2
    exit 2
    ;;
esac
EOF
chmod +x "${JAIPH_E2E_BIN_DIR}/gh"

RUNNER_LOST_JOBS='{"jobs":[{"name":"E2E (macos-latest)","conclusion":"failure","steps":[]},{"name":"Unit","conclusion":"cancelled","steps":[{"name":"Test","conclusion":"cancelled"}]}]}'
STEP_FAILED_JOBS='{"jobs":[{"name":"Unit","conclusion":"failure","steps":[{"name":"Checkout","conclusion":"success"},{"name":"Test","conclusion":"failure"}]}]}'

# setup_run <conclusion> <jobs json> <conclusion after a re-run>
setup_run() {
  GH_FAKE_DIR="$(mktemp -d "${TEST_DIR}/gh.XXXXXX")"
  echo 1 >"${GH_FAKE_DIR}/attempt"
  printf '%s\n' "$1" >"${GH_FAKE_DIR}/conclusion"
  printf '%s\n' "$2" >"${GH_FAKE_DIR}/jobs.json"
  printf '%s\n' "$3" >"${GH_FAKE_DIR}/after_rerun"
  : >"${GH_FAKE_DIR}/reruns"
}

# check_ci [reruns budget]: sets check_rc and check_out.
check_ci() {
  set +e
  check_out="$(
    cd "${TEST_DIR}"
    GITHUB_TOKEN=e2e-dummy GH_FAKE_DIR="${GH_FAKE_DIR}" \
      GH_ACTIONS_POLL_INTERVAL=0 GH_ACTIONS_INFRA_RERUNS="${1:-3}" \
      bash "${ROOT_DIR}/.jaiph/libs/jaiphlang/gh_actions.sh" \
      check-ci nightly abc123def CI "${TEST_DIR}/ci.log" 2>&1
  )"
  check_rc=$?
  set -e
}

e2e::section "a run cut short by the runner is re-run, not reported"

setup_run failure "${RUNNER_LOST_JOBS}" success
check_ci
e2e::assert_equals "${check_rc}" "0" "check-ci passes once the re-run succeeds"
e2e::assert_equals "$(cat "${GH_FAKE_DIR}/reruns")" "run rerun 42 --failed" "only the failed jobs are re-run, once"
e2e::assert_contains "${check_out}" "CI run 42 ended failure with no failed step (runner error); re-running (1/3)" "the re-run is announced"

e2e::section "a cancelled run is re-run"

setup_run cancelled "${RUNNER_LOST_JOBS}" success
check_ci
e2e::assert_equals "${check_rc}" "0" "check-ci passes after re-running a cancelled run"
e2e::assert_equals "$(cat "${GH_FAKE_DIR}/reruns")" "run rerun 42 --failed" "the cancelled run is re-run once"

e2e::section "a failed step is reported without a re-run"

setup_run failure "${STEP_FAILED_JOBS}" success
check_ci
e2e::assert_equals "${check_rc}" "1" "check-ci fails on a failed step"
e2e::assert_equals "$(cat "${GH_FAKE_DIR}/reruns")" "" "a failed step is never re-run"
e2e::assert_contains "${check_out}" "CI failed (failure): https://github.com/jaiphlang/jaiph/actions/runs/42 (run 42)" "the failure is reported"

e2e::section "re-runs stop at GH_ACTIONS_INFRA_RERUNS"

setup_run failure "${RUNNER_LOST_JOBS}" cancelled
check_ci 2
e2e::assert_equals "${check_rc}" "1" "check-ci fails once the re-runs are used up"
e2e::assert_equals "$(wc -l <"${GH_FAKE_DIR}/reruns" | tr -d ' ')" "2" "exactly two re-runs"
e2e::assert_contains "${check_out}" "CI failed (cancelled)" "the last attempt's conclusion is reported"
