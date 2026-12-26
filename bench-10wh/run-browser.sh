#!/bin/bash
# usage: run-browser.sh <envDir> <port> <label> <scenario> [noteId]
set -u
WH=/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh
WT=$WH/worktrees/list-projection
ENV_DIR="$1"; PORT="$2"; LABEL="$3"; SCENARIO="$4"; NOTE_ID="${5:-}"
cd "$ENV_DIR/backend" || exit 1
PORT=$PORT node server.js > "$WT/bench-10wh/results/server-$LABEL.log" 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null; wait $PID 2>/dev/null' EXIT
for i in $(seq 1 600); do
  if curl -sf "http://localhost:$PORT/api/health" >/dev/null 2>&1; then break; fi
  sleep 0.1
done
node "$WT/bench-10wh/browser-bench.mjs" "http://localhost:$PORT" "$LABEL" "$WT/bench-10wh/results/$LABEL-$SCENARIO.json" "$SCENARIO" $NOTE_ID
