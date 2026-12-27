#!/bin/bash
# Reproducible full benchmark pass for one env.
# Usage: bench-10wh/run-all.sh <baseUrl> <label> <large|bignote> [slow3gCapMs]
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
BASE="$1"; LABEL="$2"; KIND="$3"; CAP="${4:-75000}"
OUT="$DIR/results"
mkdir -p "$OUT"

echo "=== test-compress edge cases ==="
node "$DIR/test-compress.mjs" | tee "$OUT/test-compress.txt"
echo "=== event-loop compression (middleware only, 12.7MB body) ==="
node "$DIR/event-loop-compress.mjs" | tee "$OUT/event-loop-compress.txt"

echo "=== measure-http $LABEL ==="
node "$DIR/measure-http.mjs" "$BASE" "$LABEL" "$KIND" | tee "$OUT/http-$LABEL.txt"

if [ "$KIND" = "large" ]; then
  TARGET=/api/entities
else
  TARGET=/api/entities
fi
echo "=== probe-event-loop $LABEL (streaming /api/entities) ==="
for enc in identity br gzip; do
  node "$DIR/probe-event-loop.mjs" "$BASE" "$TARGET" "$enc" "$LABEL-$enc" | tee -a "$OUT/probe-$LABEL.txt"
done

echo "=== bench-browser $LABEL (slow3g cap ${CAP}ms) ==="
CAP_MS="$CAP" node "$DIR/bench-browser.mjs" "$BASE" "$LABEL" "$KIND" | tee "$OUT/browser-$LABEL.txt"
