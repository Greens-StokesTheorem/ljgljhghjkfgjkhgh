// Micro-benchmark: baseline uploads embed scan (all entity rows -> JS regex)
// vs fixed embedUploadsInto (skip when uploads dir empty / SQL prefilter).
// Usage: node embed-micro.mjs <envDir>
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [envDirArg] = process.argv.slice(2);
const envDir = path.resolve(envDirArg);
const backend = path.join(envDir, "backend");
const backupsDir = path.join(backend, "backups");
const require = createRequire(path.join(backend, "package.json"));
const Database = require("better-sqlite3");
const util = await import(pathToFileURL(path.join(backend, "backup-util.js")).href);
const store = await import(pathToFileURL(path.join(backend, "uploads-store.js")).href);

function baselineEmbed(backupPath) {
  const backupDb = new Database(backupPath);
  try {
    backupDb.exec(
      "CREATE TABLE IF NOT EXISTS upload_files (name TEXT PRIMARY KEY, data BLOB)",
    );
    const refs = new Set();
    for (const row of backupDb.prepare("SELECT content, cover FROM entities").all()) {
      for (const f of store.scanUploadRefs(row.content)) refs.add(f);
      const coverRef = store.scanCoverRef(row.cover);
      if (coverRef) refs.add(coverRef);
    }
    const ins = backupDb.prepare(
      "INSERT OR REPLACE INTO upload_files (name, data) VALUES (?, ?)",
    );
    let n = 0;
    for (const name of refs) {
      const buf = store.readUpload(name);
      if (buf) {
        ins.run(name, buf);
        n++;
      }
    }
    return n;
  } finally {
    backupDb.close();
  }
}

function dropUploadTable(p) {
  const d = new Database(p);
  try {
    d.exec("DROP TABLE IF EXISTS upload_files");
  } finally {
    d.close();
  }
}

const src = path.join(backend, "workspace.db");
const work = path.join(backupsDir, ".embed-micro-copy.db");
fs.mkdirSync(backupsDir, { recursive: true });
fs.copyFileSync(src, work);
dropUploadTable(work);

const uploadsFiles = store.listUploadFiles().length;
// Warm-up page cache
baselineEmbed(work);
dropUploadTable(work);
util.embedUploadsInto(work);
dropUploadTable(work);

const times = [];
for (let i = 0; i < 3; i++) {
  let t = performance.now();
  const b = baselineEmbed(work);
  const baseMs = +(performance.now() - t).toFixed(1);
  dropUploadTable(work);
  t = performance.now();
  const f = util.embedUploadsInto(work);
  const fixMs = +(performance.now() - t).toFixed(1);
  dropUploadTable(work);
  times.push({ baseMs, fixMs, baselineEmbedded: b, fixedEmbedded: f });
}
fs.rmSync(work, { force: true });
const med = (k) => {
  const s = times.map((x) => x[k]).sort((a, b) => a - b);
  return s[1];
};
console.log(
  JSON.stringify(
    {
      env: path.basename(envDir),
      uploadFilesOnDisk: uploadsFiles,
      runs: times,
      medianBaseMs: med("baseMs"),
      medianFixMs: med("fixMs"),
    },
    null,
    2,
  ),
);
