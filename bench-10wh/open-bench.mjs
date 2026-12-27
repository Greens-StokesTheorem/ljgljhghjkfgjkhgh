// In-process schema-open cost (database.js import: migrations + index no-op +
// seeding), separate from server auto-backup. Spawns a fresh node process per run.
//   node bench-10wh/open-bench.mjs large|huge <beforeEnv> [runs]
import fs from "fs";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WH = "/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh";
const tree = path.resolve(__dirname, "..");
const dataset = process.argv[2] || "large";
const beforeEnv = process.argv[3] || `fix-indexes-before-${dataset}`;
const runs = Number(process.argv[4] || 3);
const scratchDir = path.join(__dirname, "scratch", `open-${dataset}`);
fs.rmSync(scratchDir, { recursive: true, force: true });
fs.mkdirSync(scratchDir, { recursive: true });

function prep(name, databaseJs) {
  const dir = path.join(scratchDir, name);
  fs.mkdirSync(path.join(dir, "db"), { recursive: true });
  fs.copyFileSync(databaseJs, path.join(dir, "db/database.js"));
  fs.copyFileSync(path.join(tree, "backend/search-text.js"), path.join(dir, "search-text.js"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
  fs.symlinkSync(fs.realpathSync(path.join(tree, "backend/node_modules")), path.join(dir, "node_modules"));
  fs.copyFileSync(path.join(WH, "datasets", `${dataset}.db`), path.join(dir, "workspace.db"));
  return dir;
}
const dirB = prep("before", path.join(WH, "envs", beforeEnv, "backend/db/database.js"));
const dirA = prep("after", path.join(tree, "backend/db/database.js"));

function timeImport(dir, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", `const t=performance.now(); const m=await import(${JSON.stringify(path.join(dir, "db/database.js") + "?r=" + i)}); m.default.close(); console.log((performance.now()-t).toFixed(1));`],
      { encoding: "utf8" },
    );
    if (r.status !== 0) throw new Error(r.stderr);
    out.push(Number(r.stdout.trim()));
  }
  return out;
}
const med = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const b = timeImport(dirB, runs);
const a = timeImport(dirA, runs);
console.log(
  JSON.stringify({
    dataset,
    runs,
    note: "run 1 = v17 → v18 upgrade (includes one-time index build); runs 2+ = warm open with indexes present (CREATE INDEX IF NOT EXISTS no-op)",
    beforeMs: b,
    afterMs: a,
    beforeMedianWarmMs: b.length > 1 ? med(b.slice(1)) : b[0],
    afterMedianWarmMs: a.length > 1 ? med(a.slice(1)) : a[0],
  }),
);
