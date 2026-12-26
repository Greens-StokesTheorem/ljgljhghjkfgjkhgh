// 10WH picker-endpoint correctness check (spawns env backend on --port).
// Usage: node bench-10wh/correctness.mjs --env fix-picker-fix-small --port 3986
import { spawn } from "node:child_process";
import path from "node:path";

const WH =
  process.env.WH ||
  "/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh";
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i].startsWith("--")) {
    const k = process.argv[i].replace(/^--/, "");
    const next = process.argv[i + 1];
    if (next === undefined || next.startsWith("--")) args[k] = true;
    else {
      args[k] = next;
      i++;
    }
  }
}
const ENV = args.env;
const PORT = Number(args.port || 3986);
if (!ENV) {
  console.error("--env <envName> required");
  process.exit(1);
}
const backendDir = path.join(WH, "envs", ENV, "backend");
const base = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(process.execPath, ["server.js"], {
  cwd: backendDir,
  env: { ...process.env, PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});
let srvOut = "";
child.stdout.on("data", (d) => (srvOut += d));
child.stderr.on("data", (d) => (srvOut += d));
let exited = false;
child.on("exit", () => (exited = true));

async function waitHealth() {
  const t0 = performance.now();
  for (;;) {
    if (exited) throw new Error("server exited: " + srvOut);
    try {
      const r = await fetch(base + "/api/health");
      if (r.ok) return;
    } catch {}
    if (performance.now() - t0 > 60000) throw new Error("server did not start");
    await sleep(25);
  }
}
async function api(pathname, opts = {}) {
  const res = await fetch(base + "/api" + pathname, {
    headers: { "content-type": "application/json" },
    ...opts,
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log("PASS", name);
  else {
    failures++;
    console.log("FAIL", name, detail ?? "");
  }
}

const created = [];
try {
  await waitHealth();
  const stamp = Date.now();
  const longText =
    "Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega ".repeat(
      4,
    );
  const noteTitle = `Correctness ${stamp}`;
  const note = (
    await api("/entities", {
      method: "POST",
      body: JSON.stringify({
        type: "note",
        title: noteTitle,
        content: JSON.stringify({
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: longText }] }],
        }),
        tags: ["correctness", "picker"],
        icon: "🧪",
      }),
    })
  ).body;
  created.push(note.id);
  const task = (
    await api("/entities", {
      method: "POST",
      body: JSON.stringify({ type: "task", title: `Task ${stamp}`, status: "doing" }),
    })
  ).body;
  created.push(task.id);
  const daily = (
    await api("/entities", {
      method: "POST",
      body: JSON.stringify({ type: "note", title: "2099-12-30" }),
    })
  ).body;
  created.push(daily.id);
  const trashed = (
    await api("/entities", {
      method: "POST",
      body: JSON.stringify({ type: "note", title: `Trash ${stamp}` }),
    })
  ).body;
  created.push(trashed.id);
  await api(`/entities/${trashed.id}`, { method: "DELETE" });

  const res = await api("/entities/picker");
  check("GET /api/entities/picker -> 200 array", res.status === 200 && Array.isArray(res.body));
  const rows = res.body;
  const expectedKeys = [
    "excerpt",
    "icon",
    "id",
    "status",
    "tags",
    "title",
    "type",
    "updated_at",
  ].join(",");
  check(
    "every row has exactly the minimal summary keys",
    rows.every((r) => Object.keys(r).sort().join(",") === expectedKeys),
    JSON.stringify(
      rows.find((r) => Object.keys(r).sort().join(",") !== expectedKeys) || null,
    ),
  );
  const row = rows.find((r) => r.id === note.id);
  check("created note present", !!row);
  if (row) {
    check("note fields preserved (type/title/icon/tags)", row.type === "note" && row.title === noteTitle && row.icon === "🧪" && JSON.parse(row.tags).join(",") === "correctness,picker");
    check("excerpt is server-computed and capped at 160 chars", row.excerpt.length === 160 && row.excerpt.startsWith("Alpha beta gamma"), `len=${row.excerpt.length}`);
    check("no content/search_text/props leaked", !("content" in row) && !("search_text" in row) && !("props" in row));
  }
  const taskRow = rows.find((r) => r.id === task.id);
  check("task summary preserves type+status", taskRow?.type === "task" && taskRow?.status === "doing");
  check("daily note excluded", !rows.some((r) => r.id === daily.id || /^\d{4}-\d{2}-\d{2}$/.test(r.title)));
  check("trashed note excluded", !rows.some((r) => r.id === trashed.id));
  const full = await api(`/entities/${note.id}`);
  check("GET /api/entities/:id still returns full entity with content", full.status === 200 && typeof full.body.content === "string" && full.body.content.includes("Alpha beta"));
  const pickerCount = rows.length;
  const list = await api("/entities");
  check(
    "picker rows <= live non-daily list rows",
    pickerCount <= list.body.length,
    `picker=${pickerCount} list=${list.body.length}`,
  );
  check(
    "picker excludes daily but list default excludes daily too",
    !list.body.some((r) => r.id === daily.id),
  );
} catch (err) {
  failures++;
  console.log("ERROR", err?.stack || err);
} finally {
  for (const id of created.reverse()) {
    try {
      await api(`/entities/${id}/permanent`, { method: "DELETE" });
    } catch {}
  }
  try {
    child.kill("SIGTERM");
  } catch {}
  await sleep(200);
  try {
    if (!exited) child.kill("SIGKILL");
  } catch {}
}
console.log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
