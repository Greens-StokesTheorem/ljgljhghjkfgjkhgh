#!/bin/bash
# Derive graph scaling DBs (n=250/500/1000/2000/3000) from the shared graph.db.
# Keeps the first N entities (by insertion order) and the links/props among them.
# usage: make-dbs.sh [outdir]   (default: $WH/envs/fix-graph-layout-data/dbs)
set -euo pipefail
WH=/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh
OUT="${1:-$WH/envs/fix-graph-layout-data/dbs}"
SRC="$WH/datasets/graph.db"
mkdir -p "$OUT"
for n in 250 500 1000 2000 3000; do
  dst="$OUT/graph-$n.db"
  rm -f "$dst" "$dst-wal" "$dst-shm"
  if [ "$n" = "3000" ]; then cp "$SRC" "$dst"; else
    cp "$SRC" "$dst"
    sqlite3 "$dst" <<SQL
PRAGMA foreign_keys = ON;
PRAGMA trusted_schema = ON;
CREATE TEMP TABLE keep AS SELECT id FROM entities ORDER BY rowid LIMIT $n;
DELETE FROM entities WHERE id NOT IN (SELECT id FROM keep);
DELETE FROM entity_links WHERE source_id NOT IN (SELECT id FROM keep) OR target_id NOT IN (SELECT id FROM keep);
VACUUM;
SQL
  fi
  echo "graph-$n.db: nodes=$(sqlite3 "$dst" "select count(*) from entities where deleted_at is null and type in ('note','task') and title not glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'") links=$(sqlite3 "$dst" "select count(*) from entity_links l join entities a on a.id=l.source_id and a.type in ('note','task') and a.deleted_at is null join entities b on b.id=l.target_id and b.type in ('note','task') and b.deleted_at is null")"
done
