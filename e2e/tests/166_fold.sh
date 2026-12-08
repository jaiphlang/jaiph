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

e2e::section "A fold makes each round its own [i] node whose steps keep their names"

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

seq_out="$(e2e::run "seq.jh")"
# Full progress-tree snapshot: each round is a `fold [i]` node and the real step
# name (`script mark`) survives as its child — not a relabelled `script [i]`.
e2e::expect_stdout "${seq_out}" <<'EOF'

Jaiph: Running seq.jh

def main
  ▸ fold [0]
  ·   ▸ script mark (1="a")
  ·   ✓ script mark (<time>)
  ✓ fold [0] (<time>)
  ▸ fold [1]
  ·   ▸ script mark (1="b")
  ·   ✓ script mark (<time>)
  ✓ fold [1] (<time>)
  ▸ fold [2]
  ·   ▸ script mark (1="c")
  ·   ✓ script mark (<time>)
  ✓ fold [2] (<time>)
  ℹ got=abc
✓ PASS def main (<time>)
EOF
# Full .out comparison: the def's stdout is exactly the one logged line.
e2e::expect_out "seq.jh" "main" 'got=abc'
# The leaf keeps its real name on disk (`script__mark`), not a `[i]` placeholder.
dir="$(e2e::run_dir "seq.jh")"
[[ -n "$(find "${dir}" -name '*script__mark.out' -print -quit)" ]] || e2e::fail "missing named mark step"
[[ -z "$(find "${dir}" -name '*script___0_.out' -print -quit)" ]] || e2e::fail "round step must not be relabelled [i]"
# run_summary.jsonl shape: the `[0]` round node is kind `fold` carrying an `index`,
# and its child keeps the real func/name `mark` (grouped by the round's `id`).
summary="${dir}run_summary.jsonl"
round_id="$(python3 - "${summary}" <<'PY'
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
start = next(r for r in rows if r.get("type") == "STEP_START" and r.get("kind") == "fold" and r.get("index") == 0)
assert start["name"] == "[0]" and start["func"] == "fold", start
child = next(r for r in rows if r.get("type") == "STEP_START" and r.get("parent_id") == start["id"])
assert child["kind"] == "script" and child["name"] == "mark" and child["func"] == "mark", child
assert "index" not in child, child
print(start["id"])
PY
)" || e2e::fail "run_summary.jsonl fold shape mismatch"
[[ -n "${round_id}" ]] || e2e::fail "run_summary.jsonl missing fold [0] round node"
e2e::pass "a sequential fold nests its real-named steps under each [i] round node, pinned in run_summary.jsonl"

e2e::section "A comprehension element is an [i] node whose call keeps its name"

cat > "${TEST_DIR}/comp.jh" <<'EOF'
script review = 'printf "%s!" "$1"'
export def main() {
  const xs = [{ n: "a" }, { n: "b" }]
  const out = [review(x.n) for x in xs]
  log "got=${out}"
}
EOF

comp_out="$(e2e::run "comp.jh")"
# Full progress-tree snapshot: each element is a `comprehension [i]` node and the
# call keeps its real name (`script review`) as its only child.
e2e::expect_stdout "${comp_out}" <<'EOF'

Jaiph: Running comp.jh

def main
  ▸ comprehension [0]
  ·   ▸ script review (1="a")
  ·   ✓ script review (<time>)
  ✓ comprehension [0] (<time>)
  ▸ comprehension [1]
  ·   ▸ script review (1="b")
  ·   ✓ script review (<time>)
  ✓ comprehension [1] (<time>)
  ℹ got=["a!","b!"]
✓ PASS def main (<time>)
EOF
dir="$(e2e::run_dir "comp.jh")"
[[ -n "$(find "${dir}" -name '*script__review.out' -print -quit)" ]] || e2e::fail "missing named review step"
e2e::pass "a comprehension nests its real-named call under each [i] element node"
