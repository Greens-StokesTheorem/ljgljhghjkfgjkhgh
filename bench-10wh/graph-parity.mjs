// Semantic parity check between baseline and fixed GET /api/graph.
// usage: node bench-10wh/graph-parity.mjs <envBefore> <portBefore> <envAfter> <portAfter> [tag]
// Spawns both backends, fetches /api/graph and /api/graph?tag=, compares node id sets,
// edges, and the per-node fields GraphView reads (id,title,type,status,tags), then kills both.
import { spawn } from "child_process";
import path from "path";

const [envBefore, portBefore, envAfter, portAfter, tag = "exam"] =
  process.argv.slice(2);
if (!envBefore || !portBefore || !envAfter || !portAfter)
  throw new Error("usage: graph-parity.mjs <envBefore> <pB> <envAfter> <pA> [tag]");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function start(env, port) {
  const dir = path.join(env, "backend");
  const child = spawn(process.execPath, ["server.js"], {
    cwd: dir,
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const base = `http://localhost:${port}`;
  const t0 = performance.now();
  for (;;) {
    try {
      const r = await fetch(base + "/api/health");
      if (r.ok) return { child, base };
    } catch {}
    if (performance.now() - t0 > 60000)
      throw new Error("server did not start: " + out);
    await sleep(15);
  }
}
const stop = (s) =>
  new Promise((r) => {
    s.child.once("exit", r);
    s.child.kill("SIGTERM");
  });

const b = await start(envBefore, portBefore);
const a = await start(envAfter, portAfter);
const get = async (base, url) => (await fetch(base + url)).json();
const canon = (g) => {
  const nodes = g.nodes
    .map((n) => ({ id: n.id, title: n.title, type: n.type, status: n.status, tags: n.tags }))
    .sort((x, y) => String(x.id).localeCompare(String(y.id)));
  const edges = g.edges
    .map((e) => `${e.source_id}->${e.target_id}`)
    .sort();
  return { nodes, edges };
};
const checks = [];
for (const url of ["/api/graph", `/api/graph?tag=${encodeURIComponent(tag)}`]) {
  const [gb, ga] = await Promise.all([get(b.base, url), get(a.base, url)]);
  const cb = canon(gb),
    ca = canon(ga);
  const keysA = [...new Set(ga.nodes.flatMap((n) => Object.keys(n)))].sort();
  const keysB = [...new Set(gb.nodes.flatMap((n) => Object.keys(n)))].sort();
  const res = {
    url,
    beforeNodes: gb.nodes.length,
    afterNodes: ga.nodes.length,
    beforeEdges: gb.edges.length,
    afterEdges: ga.edges.length,
    beforeKeys: keysB,
    afterKeys: keysA,
    nodesEqual: JSON.stringify(cb.nodes) === JSON.stringify(ca.nodes),
    edgesEqual: JSON.stringify(cb.edges) === JSON.stringify(ca.edges),
    afterDropsContent: ga.nodes.every((n) => !("content" in n)),
    afterDropsSearchText: ga.nodes.every((n) => !("search_text" in n)),
    afterDropsProps: ga.nodes.every((n) => !("props" in n)),
    afterHasNeededFields: ga.nodes.every(
      (n) =>
        typeof n.id === "string" &&
        typeof n.title === "string" &&
        typeof n.type === "string" &&
        "status" in n &&
        "tags" in n,
    ),
    afterNoDailyOrEvents: ga.nodes.every(
      (n) =>
        (n.type === "note" || n.type === "task") &&
        !/^\d{4}-\d{2}-\d{2}$/.test(n.title || ""),
    ),
  };
  checks.push(res);
  console.log(JSON.stringify(res));
}
await Promise.all([stop(b), stop(a)]);
const ok = checks.every(
  (c) =>
    c.nodesEqual &&
    c.edgesEqual &&
    c.afterDropsContent &&
    c.afterDropsSearchText &&
    c.afterDropsProps &&
    c.afterHasNeededFields &&
    c.afterNoDailyOrEvents,
);
console.log(ok ? "PARITY OK" : "PARITY FAILED");
process.exit(ok ? 0 : 1);
