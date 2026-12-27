// Compare two response-dump directories produced by bench.mjs.
// usage: node bench-10wh/compare.mjs <beforeDumpDir> <afterDumpDir>
import fs from "fs";
import path from "path";

const [beforeDir, afterDir] = process.argv.slice(2);
if (!beforeDir || !afterDir) {
  console.error("usage: node compare.mjs <beforeDumpDir> <afterDumpDir>");
  process.exit(1);
}
const files = fs.readdirSync(beforeDir).filter((f) => f.endsWith(".json")).sort();
let diffs = 0;
function walk(a, b, p, out) {
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ path: p, before: a, after: b });
    return;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    out.push({ path: p, before: a, after: b });
    return;
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) out.push({ path: p + ".length", before: a.length, after: b.length });
    for (let i = 0; i < Math.min(a.length, b.length); i++) walk(a[i], b[i], `${p}[${i}]`, out);
    return;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) walk(a[k], b[k], p ? `${p}.${k}` : k, out);
}
for (const f of files) {
  const af = path.join(afterDir, f);
  if (!fs.existsSync(af)) {
    console.log(`MISSING after dump: ${f}`);
    diffs++;
    continue;
  }
  const a = JSON.parse(fs.readFileSync(path.join(beforeDir, f), "utf8"));
  const b = JSON.parse(fs.readFileSync(af, "utf8"));
  const out = [];
  walk(a, b, "", out);
  if (out.length === 0) {
    console.log(`IDENTICAL ${f}`);
  } else {
    diffs++;
    console.log(`DIFF      ${f} (${out.length} field(s))`);
    for (const d of out.slice(0, 30)) {
      console.log(`   ${d.path}: before=${JSON.stringify(d.before)} after=${JSON.stringify(d.after)}`);
    }
    if (out.length > 30) console.log(`   … ${out.length - 30} more`);
  }
}
const extra = fs.readdirSync(afterDir).filter((f) => f.endsWith(".json") && !files.includes(f));
if (extra.length) console.log("extra after dumps:", extra.join(", "));
console.log(diffs === 0 ? "ALL IDENTICAL" : `${diffs} file(s) differ`);
