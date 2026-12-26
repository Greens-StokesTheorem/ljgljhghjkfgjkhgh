#!/bin/bash
# Reproducible 10WH sidebar-tree before/after benchmark runner.
# Expects envs fix-sidebar-{before,after}-{small,large,huge} created via
#   tools/new-env.sh fix-sidebar-before-<ds> <ds>
#   tools/new-env-from-tree.sh fix-sidebar-after-<ds> <WT> <ds>
set -eo pipefail
WH=/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh
WT="$WH/worktrees/sidebar-tree"
BENCH="$WT/bench-10wh"
PORT=3979
mkdir -p "$BENCH/results"

run_one() {
  local envdir="$1"; local tag="$2"; local outfile="$3"; shift 3
  if lsof -nP -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; then
    echo "ERROR: port $PORT is already in use" >&2; return 1
  fi
  (cd "$WH/envs/$envdir/backend" && PORT=$PORT exec node server.js > "/tmp/fix-sidebar-$tag.log" 2>&1) &
  local pid=$!
  for i in $(seq 1 60); do curl -sf "http://localhost:$PORT/api/health" >/dev/null && break; sleep 0.5; done
  local rc=0
  (cd "$BENCH" && node sidebar-bench.mjs "http://localhost:$PORT" "$tag" --json="results/$outfile" "$@") > "/tmp/fix-sidebar-bench-$tag.out" 2>&1 || rc=$?
  tail -n 4 "/tmp/fix-sidebar-bench-$tag.out"
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  sleep 1
  return $rc
}

# Usage: run-bench.sh [condition ...]  (default: all)
cases="${*:-large large-cpu4 large-slow4g huge small}"
for phase in before after; do
  for c in $cases; do
    case "$c" in
      large) run_one "fix-sidebar-$phase-large" "$phase-large" "$phase-large.json" --runs=3 --interact ;;
      large-cpu4) run_one "fix-sidebar-$phase-large" "$phase-large-cpu4" "$phase-large-cpu4.json" --runs=2 --cpu=4 --interact ;;
      large-slow4g) run_one "fix-sidebar-$phase-large" "$phase-large-slow4g" "$phase-large-slow4g.json" --runs=1 --net=slow4g ;;
      huge) run_one "fix-sidebar-$phase-huge" "$phase-huge" "$phase-huge.json" --runs=3 --interact ;;
      small) run_one "fix-sidebar-$phase-small" "$phase-small" "$phase-small.json" --runs=2 --interact ;;
    esac
  done
done
