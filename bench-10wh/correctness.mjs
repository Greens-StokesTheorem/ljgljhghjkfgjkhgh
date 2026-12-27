// 10WH list-projection API correctness checks.
// usage: node correctness.mjs <envDir> <port>
// Spawns <envDir>/backend/server.js, exercises every write path + projection
// contract, cleans up everything it creates, then kills the server.
import { spawn } from "child_process";
import path from "path";
import { createRequire } from "module";

const [envDir, portArg] = process.argv.slice(2);
const PORT = Number(portArg || 3965);
const backendDir = path.join(envDir, "backend");
const Database = createRequire(path.join(backendDir, "package.json"))(
  "better-sqlite3",
);
const base = `http://localhost:${PORT}`;
const child = spawn(process.execPath, ["server.js"], {
  cwd: backendDir,
  env: { ...process.env, PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});
let out = "";
child.stdout.on("data", (d) => (out += d));
child.stderr.on("data", (d) => (out += d));
const t0 = performance.now();
for (;;) {
  try {
    const r = await fetch(base + "/api/health");
    if (r.ok) break;
  } catch {}
  if (performance.now() - t0 > 120000) throw new Error("server did not start: " + out);
  await new Promise((r) => setTimeout(r, 20));
}
console.log(`server up in ${(performance.now() - t0).toFixed(0)}ms`);

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${extra !== undefined ? " :: " + JSON.stringify(extra) : ""}`);
  }
}
async function req(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, json };
}

const created = [];
const doc = (...blocks) => JSON.stringify({ type: "doc", content: blocks });
const para = (text) => ({ type: "paragraph", content: [{ type: "text", text }] });
const longText = "L".repeat(260);
const img = (src) => ({ type: "image", attrs: { src } });

try {
  // ---- list projection shape
  const list = await req("GET", "/api/entities");
  check("GET /api/entities 200 array", list.status === 200 && Array.isArray(list.json));
  const rows = list.json;
  check("list rows > 0", rows.length > 0, rows.length);
  check("list rows omit content", rows.every((r) => !("content" in r)));
  check("list rows omit search_text", rows.every((r) => !("search_text" in r)));
  check("list rows include excerpt", rows.every((r) => "excerpt" in r));
  check("list rows include first_image", rows.every((r) => "first_image" in r));
  check("list rows keep props object", rows.every((r) => r.props && typeof r.props === "object"));
  check("list rows keep metadata", rows.every((r) => r.id && r.type && r.title !== undefined && "tags" in r && "updated_at" in r));
  // FTS branch shape
  const fts = await req("GET", "/api/entities?q=type:note");
  check("FTS operator branch 200", fts.status === 200 && Array.isArray(fts.json));
  check("FTS rows omit content/search_text", fts.json.every((r) => !("content" in r) && !("search_text" in r)));
  check("FTS rows include excerpt/first_image", fts.json.every((r) => "excerpt" in r && "first_image" in r));

  // ---- escape hatch
  const full = await req("GET", "/api/entities?include=content&limit=5");
  check("?include=content returns content", full.status === 200 && full.json.length === 5 && full.json.every((r) => typeof r.content === "string"));
  check("?include=content keeps search_text (legacy shape)", full.json.every((r) => "search_text" in r));
  const full2 = await req("GET", "/api/entities?full=1&limit=2");
  check("?full=1 returns content", full2.status === 200 && full2.json.length === 2 && full2.json.every((r) => typeof r.content === "string"));

  // ---- limit / offset
  const lim1 = await req("GET", "/api/entities?limit=1");
  check("?limit=1 returns 1 row", lim1.status === 200 && lim1.json.length === 1);
  check("?limit=1 same first row as default", lim1.json[0]?.id === rows[0]?.id);
  const lim2off = await req("GET", "/api/entities?limit=2&offset=1");
  check("?limit=2&offset=1 matches default slice", lim2off.status === 200 && lim2off.json.length === 2 && lim2off.json[0]?.id === rows[1]?.id && lim2off.json[1]?.id === rows[2]?.id);
  const offOnly = await req("GET", "/api/entities?offset=2&limit=1");
  check("offset works", offOnly.json[0]?.id === rows[2]?.id);
  const opLim = await req("GET", "/api/entities?q=type:note&limit=2");
  const opAll = await req("GET", "/api/entities?q=type:note");
  check("operator list ?limit=2 returns 2 rows in same order", opLim.status === 200 && opLim.json.length === 2 && opLim.json[0]?.id === opAll.json[0]?.id && opLim.json[1]?.id === opAll.json[1]?.id);
  const opOff = await req("GET", "/api/entities?q=type:note&limit=1&offset=1");
  check("operator list offset works", opOff.status === 200 && opOff.json.length === 1 && opOff.json[0]?.id === opAll.json[1]?.id);
  for (const bad of ["limit=-1", "limit=abc", "limit=1.5", "offset=-2", "offset=xyz"]) {
    const r = await req("GET", `/api/entities?${bad}`);
    check(`?${bad} → 400`, r.status === 400, r.status);
  }
  const zero = await req("GET", "/api/entities?limit=0");
  check("?limit=0 returns []", zero.status === 200 && zero.json.length === 0);

  // ---- POST populates excerpt / first_image
  const post = await req("POST", "/api/entities", {
    type: "note",
    title: "10wh-correctness-" + Date.now(),
    content: doc(para(longText), { type: "paragraph", content: [img("/uploads/10wh-a.png")] }),
  });
  check("POST 201", post.status === 201, post.status);
  const id = post.json.id;
  created.push(id);
  check("POST excerpt = first 200 chars", post.json.excerpt === longText.slice(0, 200), { len: post.json.excerpt?.length });
  check("POST first_image populated", post.json.first_image === "/uploads/10wh-a.png", post.json.first_image);
  check("POST returns full content", typeof post.json.content === "string" && post.json.content.includes("uploads/10wh-a.png"));

  // ---- entity detail still full content
  const detail = await req("GET", `/api/entities/${id}`);
  check("GET /:id has content", detail.status === 200 && typeof detail.json.content === "string" && detail.json.content.includes(longText));
  check("GET /:id has excerpt/first_image", detail.json.excerpt === longText.slice(0, 200) && detail.json.first_image === "/uploads/10wh-a.png");

  // ---- PUT content updates excerpt / first_image
  const put = await req("PUT", `/api/entities/${id}`, {
    content: doc(para("updated body text"), { type: "paragraph", content: [img("/uploads/10wh-b.png")] }),
  });
  check("PUT 200", put.status === 200, put.status);
  check("PUT updates excerpt", put.json.excerpt === "updated body text", put.json.excerpt);
  check("PUT updates first_image", put.json.first_image === "/uploads/10wh-b.png", put.json.first_image);
  const listAfterPut = await req("GET", `/api/entities?limit=1000`);
  const listed = listAfterPut.json.find((r) => r.id === id);
  check("list reflects PUT excerpt/first_image", listed && listed.excerpt === "updated body text" && listed.first_image === "/uploads/10wh-b.png" && !("content" in listed));
  // PUT metadata only leaves preview untouched
  await req("PUT", `/api/entities/${id}`, { title: "10wh-renamed" });
  const afterMeta = await req("GET", `/api/entities/${id}`);
  check("PUT metadata-only keeps excerpt/first_image", afterMeta.json.excerpt === "updated body text" && afterMeta.json.first_image === "/uploads/10wh-b.png");

  // ---- read-time self-heal: NULL cached previews are derived on read + persisted
  {
    const rawDb = new Database(path.join(backendDir, "workspace.db"));
    rawDb
      .prepare("UPDATE entities SET excerpt = NULL, first_image = NULL WHERE id = ?")
      .run(id);
    const healedList = await req("GET", "/api/entities?limit=1000");
    const healedRow = healedList.json.find((r) => r.id === id);
    check(
      "read-time fallback hydrates null excerpt in list",
      healedRow && healedRow.excerpt === "updated body text",
      healedRow && { e: healedRow.excerpt, i: healedRow.first_image },
    );
    check(
      "read-time fallback hydrates first_image",
      healedRow && healedRow.first_image === "/uploads/10wh-b.png",
      healedRow && healedRow.first_image,
    );
    const stored = rawDb
      .prepare("SELECT excerpt, first_image FROM entities WHERE id = ?")
      .get(id);
    check(
      "read-time fallback persists cached columns",
      stored.excerpt === "updated body text" &&
        stored.first_image === "/uploads/10wh-b.png",
      stored,
    );
    // FTS branch self-heals too
    rawDb
      .prepare("UPDATE entities SET excerpt = NULL, first_image = NULL WHERE id = ?")
      .run(id);
    const healedFts = await req("GET", "/api/entities?q=updated");
    const ftsRow = healedFts.json.find((r) => r.id === id);
    check(
      "read-time fallback hydrates null excerpt in FTS branch",
      ftsRow &&
        ftsRow.excerpt === "updated body text" &&
        ftsRow.first_image === "/uploads/10wh-b.png",
      ftsRow && { e: ftsRow.excerpt, i: ftsRow.first_image },
    );

    // ---- direct DB writes (bypassing API routes) are covered:
    // 1) raw INSERT without excerpt columns (NULL cached previews)
    const directId = `10wh-direct-${Date.now()}`;
    const directInsertContent = doc(
      para("raw insert body"),
      { type: "paragraph", content: [img("/uploads/10wh-direct-1.png")] },
    );
    rawDb
      .prepare(
        "INSERT INTO entities (id, type, title, content) VALUES (?, 'note', ?, ?)",
      )
      .run(directId, "10wh-direct", directInsertContent);
    const insRaw = rawDb
      .prepare("SELECT excerpt, first_image FROM entities WHERE id = ?")
      .get(directId);
    check(
      "raw INSERT starts with NULL cached previews",
      insRaw.excerpt === null && insRaw.first_image === null,
      insRaw,
    );
    const insList = await req("GET", "/api/entities?limit=1000");
    const insRow = insList.json.find((r) => r.id === directId);
    check(
      "raw INSERT row is self-healed on list read",
      insRow &&
        insRow.excerpt === "raw insert body" &&
        insRow.first_image === "/uploads/10wh-direct-1.png",
      insRow && { e: insRow.excerpt, i: insRow.first_image },
    );
    const insStored = rawDb
      .prepare("SELECT excerpt, first_image FROM entities WHERE id = ?")
      .get(directId);
    check(
      "raw INSERT self-heal is persisted",
      insStored.excerpt === "raw insert body" &&
        insStored.first_image === "/uploads/10wh-direct-1.png",
      insStored,
    );
    // 2) raw UPDATE of content only (writer never touches excerpt/first_image)
    rawDb
      .prepare("UPDATE entities SET content = ? WHERE id = ?")
      .run(
        doc(
          para("raw update body"),
          { type: "paragraph", content: [img("/uploads/10wh-direct-2.png")] },
        ),
        directId,
      );
    const updRaw = rawDb
      .prepare("SELECT excerpt, first_image FROM entities WHERE id = ?")
      .get(directId);
    check(
      "raw content UPDATE trigger nulls stale cached previews",
      updRaw.excerpt === null && updRaw.first_image === null,
      updRaw,
    );
    const updList = await req("GET", "/api/entities?limit=1000");
    const updRow = updList.json.find((r) => r.id === directId);
    check(
      "raw content UPDATE row is self-healed on list read",
      updRow &&
        updRow.excerpt === "raw update body" &&
        updRow.first_image === "/uploads/10wh-direct-2.png",
      updRow && { e: updRow.excerpt, i: updRow.first_image },
    );
    // 3) raw UPDATE removing the image + detail read (selectEntity self-heal)
    rawDb
      .prepare("UPDATE entities SET content = ? WHERE id = ?")
      .run(doc(para("raw detail body")), directId);
    const detailDirect = await req("GET", `/api/entities/${directId}`);
    check(
      "raw content UPDATE row is self-healed on detail read",
      detailDirect.json &&
        detailDirect.json.excerpt === "raw detail body" &&
        detailDirect.json.first_image === null,
      detailDirect.json && {
        e: detailDirect.json.excerpt,
        i: detailDirect.json.first_image,
      },
    );
    const detailStored = rawDb
      .prepare("SELECT excerpt, first_image FROM entities WHERE id = ?")
      .get(directId);
    check(
      "detail self-heal persists cached columns",
      detailStored.excerpt === "raw detail body" &&
        detailStored.first_image === null,
      detailStored,
    );
    rawDb.prepare("DELETE FROM entities WHERE id = ?").run(directId);
    rawDb.close();
  }

  // ---- duplicate copies excerpt / first_image
  const dup = await req("POST", `/api/entities/${id}/duplicate`);
  check("duplicate 201", dup.status === 201);
  const dupId = dup.json.id;
  created.push(dupId);
  check("duplicate excerpt/first_image", dup.json.excerpt === "updated body text" && dup.json.first_image === "/uploads/10wh-b.png", { e: dup.json.excerpt, i: dup.json.first_image });

  // ---- restore-version recomputes excerpt / first_image
  const vers = await req("GET", `/api/entities/${id}/versions`);
  check("versions exist after content edits", vers.status === 200 && vers.json.length >= 1);
  // newest version snapshot is the state before the last content edit ("updated body text" / b.png) or earlier
  const oldest = vers.json[vers.json.length - 1];
  const rv = await req("POST", `/api/entities/${id}/restore-version`, { versionId: oldest.id });
  check("restore-version 200", rv.status === 200);
  const afterRestore = await req("GET", `/api/entities/${id}`);
  const expectedExcerpt = (() => {
    try {
      const d = JSON.parse(oldest.content);
      const parts = [];
      const walk = (n) => {
        if (!n) return;
        if (n.text) parts.push(n.text);
        if (n.content) n.content.forEach(walk);
      };
      walk(d);
      return parts.join(" ").slice(0, 200);
    } catch {
      return "";
    }
  })();
  check("restore-version recomputes excerpt", afterRestore.json.excerpt === expectedExcerpt, { got: afterRestore.json.excerpt, expectedExcerpt });
  check("restore-version content applied", afterRestore.json.content === oldest.content);

  // ---- recurrence clone populates excerpt / first_image
  const task = await req("POST", "/api/entities", {
    type: "task",
    title: "10wh-recurring-" + Date.now(),
    due_date: "2026-01-01",
    content: doc(para("recurring task body"), { type: "paragraph", content: [img("/uploads/10wh-r.png")] }),
  });
  const taskId = task.json.id;
  created.push(taskId);
  await req("PUT", `/api/entities/${taskId}`, { recurrence: "daily" });
  const beforeAll = await req("GET", "/api/entities?type=task&limit=10000");
  const beforeIds = new Set(beforeAll.json.map((r) => r.id));
  const done = await req("PUT", `/api/entities/${taskId}`, { completed: 1 });
  check("complete recurring task 200", done.status === 200);
  const afterAll = await req("GET", "/api/entities?type=task&limit=10000");
  const cloned = afterAll.json.find((r) => !beforeIds.has(r.id) && r.title === task.json.title);
  check("recurrence clone created", !!cloned);
  if (cloned) {
    created.push(cloned.id);
    check("recurrence clone excerpt/first_image", cloned.excerpt === "recurring task body" && cloned.first_image === "/uploads/10wh-r.png", { e: cloned.excerpt, i: cloned.first_image });
  }

  // ---- FTS search finds body terms and returns summary rows
  const q = "zebraword" + Date.now();
  const bodyNote = await req("POST", "/api/entities", {
    type: "note",
    title: "10wh-fts-" + Date.now(),
    content: doc(para("a".repeat(300) + " " + q)),
  });
  created.push(bodyNote.json.id);
  const searched = await req("GET", `/api/entities?q=${q}`);
  const hit = searched.json.find((r) => r.id === bodyNote.json.id);
  check("FTS finds term beyond excerpt", !!hit);
  check("FTS hit row is summary-only", hit && !("content" in hit) && !("search_text" in hit) && hit.excerpt.startsWith("a".repeat(50)));
  check("FTS excerpt capped at 200", hit && hit.excerpt.length === 200);
  // FTS branch limit/offset (free-text query)
  const ftsAll = await req("GET", `/api/entities?q=${q}`);
  const ftsL = await req("GET", `/api/entities?q=${q}&limit=1`);
  check("FTS branch ?limit=1 works", ftsAll.json.length >= 1 && ftsL.status === 200 && ftsL.json.length === 1 && ftsL.json[0].id === ftsAll.json[0].id);
  const ftsO = await req("GET", `/api/entities?q=${q}&limit=1&offset=1`);
  check("FTS branch ?offset=1 works", ftsO.status === 200 && (ftsAll.json.length > 1 ? ftsO.json[0]?.id === ftsAll.json[1]?.id : ftsO.json.length === 0));

  // ---- export/import roundtrip keeps projection columns
  const exp = await req("GET", "/api/export");
  check("export payload has excerpt on entities", exp.status === 200 && exp.json.entities.some((e) => e.id === id && typeof e.excerpt === "string"));
  // simulate an OLD backup lacking excerpt/first_image
  const oldPayload = JSON.parse(JSON.stringify(exp.json));
  for (const e of oldPayload.entities) {
    delete e.excerpt;
    delete e.first_image;
  }
  // keep only one entity row + drop links/props/etc referencing others (FKs are on)
  oldPayload.entities = oldPayload.entities.filter((e) => e.id === id);
  oldPayload.links = [];
  oldPayload.props = [];
  oldPayload.versions = [];
  oldPayload.cards = [];
  oldPayload.reviews = [];
  oldPayload.daily_timeline = [];
  oldPayload.focus_sessions = [];
  oldPayload.saved_views = [];
  oldPayload.uploads = {};
  const imp = await req("POST", "/api/export", oldPayload);
  check("import old-shaped backup 200", imp.status === 200, { status: imp.status, err: imp.json });
  const afterImport = await req("GET", `/api/entities/${id}`);
  check("old-backup import recomputed excerpt", afterImport.json.excerpt === expectedExcerpt, afterImport.json.excerpt);
} finally {
  for (const id of created.reverse()) {
    try {
      await req("DELETE", `/api/entities/${id}/permanent`);
    } catch {}
  }
  child.kill("SIGTERM");
  await new Promise((r) => {
    const to = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      r();
    }, 3000);
    child.on("exit", () => {
      clearTimeout(to);
      r();
    });
  });
}
console.log(failures === 0 ? "\nALL CORRECTNESS CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
