// Verifies the SYNCEDSPACE_LIST_FULL=1 legacy compatibility mode, the
// ?include=summary opt-out, and the X-SyncedSpace-List-Projection header.
// usage: node compat-mode-test.mjs <envDir> <port>
import { spawn } from "child_process";
import path from "path";
import { createRequire } from "module";

const [envDir, portArg] = process.argv.slice(2);
const PORT = Number(portArg || 3965);
const backendDir = path.join(envDir, "backend");
const base = `http://localhost:${PORT}`;

const Database = createRequire(path.join(backendDir, "package.json"))(
  "better-sqlite3",
);
const db = new Database(path.join(backendDir, "workspace.db"), {
  readonly: true,
  fileMustExist: true,
});
const sample = db
  .prepare(
    "SELECT search_text FROM entities WHERE search_text IS NOT NULL AND length(search_text) > 20 LIMIT 1",
  )
  .get();
let term = ((sample?.search_text || "").match(/[a-zA-Z]{4,}/) || ["note"])[0];
if (term.toLowerCase() === "note") {
  term = ((sample?.search_text || "").match(/[a-zA-Z]{4,}/g) || ["note"])[1] || "note";
}
db.close();

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(
      `  FAIL ${name}${extra !== undefined ? " :: " + JSON.stringify(extra) : ""}`,
    );
  }
}

async function withServer(extraEnv, fn) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: backendDir,
    env: { ...process.env, ...extraEnv, PORT: String(PORT) },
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
    if (performance.now() - t0 > 120000) throw new Error("no start: " + out);
    await new Promise((r) => setTimeout(r, 20));
  }
  try {
    await fn(() => out);
  } finally {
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
}

async function get(url) {
  const res = await fetch(base + url);
  return { res, json: await res.json() };
}

async function waitForLog(getOut, pattern, timeout = 2000) {
  const t0 = Date.now();
  for (;;) {
    const out = getOut();
    if (pattern.test(out)) return out;
    if (Date.now() - t0 > timeout) return out;
    await new Promise((r) => setTimeout(r, 25));
  }
}

// 1) default mode (no compat env var)
await withServer({ SYNCEDSPACE_LIST_FULL: "" }, async (getOut) => {
  console.log("default mode:");
  const defaultLog = await waitForLog(getOut, /list projection: summary rows/);
  check(
    "startup log advertises summary mode + escape hatch",
    /list projection: summary rows/.test(defaultLog) &&
      /\?include=content/.test(defaultLog) &&
      /SYNCEDSPACE_LIST_FULL=1/.test(defaultLog),
    defaultLog.split("\n").filter((l) => l.includes("list projection")),
  );
  let { res, json } = await get("/api/entities?limit=3");
  check(
    "default header summary",
    res.headers.get("x-syncedspace-list-projection") === "summary",
    res.headers.get("x-syncedspace-list-projection"),
  );
  check(
    "default rows omit content/search_text",
    json.length > 0 &&
      json.every((e) => !("content" in e) && !("search_text" in e)),
  );
  check(
    "default rows include excerpt/first_image",
    json.every((e) => "excerpt" in e && "first_image" in e),
  );
  ({ res, json } = await get("/api/entities?limit=3&include=content"));
  check(
    "default include=content header full",
    res.headers.get("x-syncedspace-list-projection") === "full",
  );
  check(
    "default include=content rows have content",
    json.every((e) => typeof e.content === "string"),
  );
});

// 2) legacy compat mode (external URL scripts that expect the old full shape)
await withServer({ SYNCEDSPACE_LIST_FULL: "1" }, async (getOut) => {
  console.log("SYNCEDSPACE_LIST_FULL=1 compat mode:");
  const compatLog = await waitForLog(getOut, /list projection: LEGACY FULL ROWS/);
  check(
    "startup log advertises legacy full mode + summary opt-out",
    /list projection: LEGACY FULL ROWS/.test(compatLog) &&
      /SYNCEDSPACE_LIST_FULL is enabled/.test(compatLog) &&
      /\?include=summary/.test(compatLog),
    compatLog.split("\n").filter((l) => l.includes("list projection")),
  );
  let { res, json } = await get("/api/entities?limit=3");
  check(
    "compat default header full",
    res.headers.get("x-syncedspace-list-projection") === "full",
    res.headers.get("x-syncedspace-list-projection"),
  );
  check(
    "compat default rows have content + search_text",
    json.length > 0 &&
      json.every((e) => typeof e.content === "string" && "search_text" in e),
  );
  check(
    "compat default rows still include excerpt/first_image",
    json.every((e) => "excerpt" in e && "first_image" in e),
  );
  ({ res, json } = await get("/api/entities?type=note&limit=3"));
  check(
    "compat type filter full",
    res.headers.get("x-syncedspace-list-projection") === "full" &&
      json.every((e) => typeof e.content === "string" && e.type === "note"),
  );
  ({ res, json } = await get(`/api/entities?q=${encodeURIComponent(term)}`));
  check(
    "compat FTS full",
    res.headers.get("x-syncedspace-list-projection") === "full" &&
      json.length > 0 &&
      json.every((e) => typeof e.content === "string" && "search_text" in e),
    { rows: json.length },
  );
  ({ res, json } = await get("/api/entities?limit=3&include=summary"));
  check(
    "compat include=summary opts back to projection",
    res.headers.get("x-syncedspace-list-projection") === "summary" &&
      json.every(
        (e) => !("content" in e) && !("search_text" in e) && "excerpt" in e,
      ),
  );
  ({ res, json } = await get(
    `/api/entities?q=${encodeURIComponent(term)}&include=summary`,
  ));
  check(
    "compat FTS include=summary opts back to projection",
    res.headers.get("x-syncedspace-list-projection") === "summary" &&
      json.length > 0 &&
      json.every((e) => !("content" in e) && "excerpt" in e),
  );
  ({ res, json } = await get("/api/entities?type=note&limit=3&projection=summary"));
  check(
    "compat projection=summary opt-out",
    res.headers.get("x-syncedspace-list-projection") === "summary" &&
      json.every((e) => !("content" in e)),
  );
  ({ res, json } = await get("/api/entities?limit=3&full=1"));
  check(
    "compat full=1 stays full",
    res.headers.get("x-syncedspace-list-projection") === "full" &&
      json.every((e) => typeof e.content === "string"),
  );
  ({ res, json } = await get("/api/entities?limit=3&include=content"));
  check(
    "compat include=content stays full",
    res.headers.get("x-syncedspace-list-projection") === "full" &&
      json.every((e) => typeof e.content === "string"),
  );
});

console.log(
  failures === 0
    ? "\nALL COMPAT-MODE CHECKS PASSED"
    : `\n${failures} CHECK(S) FAILED`,
);
process.exit(failures === 0 ? 0 : 1);
