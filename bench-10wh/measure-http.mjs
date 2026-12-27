// Wire-size / latency / correctness benchmark for HTTP compression + caching.
// Usage: node bench-10wh/measure-http.mjs <baseUrl> <label> [large|bignote]
// Writes bench-10wh/results/http-<label>.json and prints a summary table.
import http from "node:http";
import zlib from "node:zlib";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = new URL(process.argv[2] || "http://localhost:3966");
const LABEL = process.argv[3] || "fixed-large";
const KIND = process.argv[4] || "large";
const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "results");
fs.mkdirSync(OUT_DIR, { recursive: true });

const HUB = "c9653374-2048-41cf-a396-d127dc65a058";
const BIG_NOTE = "e43ee556-52ed-4b40-8874-4903a5a09fcf";

function req(pathname, headers = {}, method = "GET") {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const r = http.request(
      {
        hostname: BASE.hostname,
        port: BASE.port,
        path: pathname,
        method,
        agent: false,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const wire = Buffer.concat(chunks);
          let decoded = wire;
          const ce = res.headers["content-encoding"];
          let decodeError = null;
          try {
            if (ce === "gzip") decoded = zlib.gunzipSync(wire);
            else if (ce === "br") decoded = zlib.brotliDecompressSync(wire);
            else if (ce) decodeError = `unexpected content-encoding ${ce}`;
          } catch (e) {
            decodeError = e.message;
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            wire: wire.length,
            decoded,
            decodeError,
            ms: performance.now() - t0,
            ttfb: null,
          });
        });
      },
    );
    r.on("error", reject);
    r.end();
  });
}

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const round = (n, d = 1) => +n.toFixed(d);

async function main() {
  // Discover entry asset names from the served index.html.
  const index = await req("/", { "Accept-Encoding": "identity" });
  const html = index.decoded.toString();
  const asset = (prefix) => {
    const m = html.match(new RegExp(`/assets/${prefix}-[^"']+\\.js`));
    return m ? m[0] : null;
  };
  const cssMatch = html.match(/\/assets\/index-[^"']+\.css/);
  const staticPaths = [
    ["GET / (index.html)", "/"],
    ["GET /assets/index-*.js", asset("index")],
    ["GET /assets/react-*.js", asset("react")],
    ["GET /assets/lucide-*.js", asset("lucide")],
    ["GET /assets/editor-*.js", "/assets/editor-DU3islHy.js"],
    ["GET /assets/index-*.css", cssMatch ? cssMatch[0] : null],
    ["GET /sw.js", "/sw.js"],
    ["GET /manifest.webmanifest", "/manifest.webmanifest"],
  ].filter(([, p]) => p);

  const apiPaths =
    KIND === "bignote"
      ? [
          ["GET /api/entities", "/api/entities"],
          ["GET /api/entities/:huge-master-note", `/api/entities/${BIG_NOTE}`],
          ["GET /api/entities/:id/versions", `/api/entities/${BIG_NOTE}/versions`],
          ["GET /api/export", "/api/export"],
          ["GET /api/health", "/api/health"],
          ["GET /api/entities?q=lattice", "/api/entities?q=lattice"],
        ]
      : [
          ["GET /api/entities", "/api/entities"],
          ["GET /api/graph", "/api/graph"],
          ["GET /api/entities/:hub", `/api/entities/${HUB}`],
          ["GET /api/export", "/api/export"],
          ["GET /api/entities?q=lattice", "/api/entities?q=lattice"],
          ["GET /api/cards/due", "/api/cards/due"],
          ["GET /api/health", "/api/health"],
        ];

  const encodings = ["identity", "gzip", "br"];
  const rows = [];
  const RUNS = 3;

  async function measure(name, pathname, isApi) {
    const base = await req(pathname, { "Accept-Encoding": "identity" });
    if (base.status !== 200) {
      rows.push({ name, path: pathname, error: `status ${base.status}` });
      console.log(`${name.padEnd(42)} ERROR status ${base.status}`);
      return;
    }
    const row = {
      name,
      path: pathname,
      status: base.status,
      raw: base.decoded.length,
      sha: sha(base.decoded),
      contentType: base.headers["content-type"] || "",
      cacheControl: base.headers["cache-control"] || "",
      etag: base.headers["etag"] || "",
      enc: {},
    };
    if (isApi) {
      try {
        JSON.parse(base.decoded.toString());
        row.jsonValid = true;
      } catch {
        row.jsonValid = false;
      }
    }
    for (const enc of encodings) {
      const times = [];
      let last = null;
      for (let i = 0; i < RUNS; i++) {
        const r = await req(pathname, { "Accept-Encoding": enc });
        times.push(r.ms);
        last = r;
      }
      const same = sha(last.decoded) === row.sha && !last.decodeError;
      row.enc[enc] = {
        status: last.status,
        ce: last.headers["content-encoding"] || "",
        vary: last.headers["vary"] || "",
        cacheControl: last.headers["cache-control"] || "",
        contentLength: last.headers["content-length"] || "",
        transferEncoding: last.headers["transfer-encoding"] || "",
        wire: last.wire,
        msMedian: round(median(times)),
        decodeOk: same,
        decodeError: last.decodeError,
      };
    }
    rows.push(row);
    const e = row.enc;
    console.log(
      `${name.padEnd(42)} raw=${(row.raw / 1024).toFixed(1).padStart(8)}KB ` +
        `gz=${(e.gzip.wire / 1024).toFixed(1).padStart(7)}KB(${row.raw / Math.max(1, e.gzip.wire)}x,${e.gzip.msMedian}ms) ` +
        `br=${(e.br.wire / 1024).toFixed(1).padStart(7)}KB(${row.raw / Math.max(1, e.br.wire)}x,${e.br.msMedian}ms) ` +
        `id=${e.identity.msMedian}ms ce=${e.br.ce || "-"}/${e.gzip.ce || "-"} vary=${!!e.br.vary} ok=${e.br.decodeOk && e.gzip.decodeOk && e.identity.decodeOk} cc=${row.cacheControl || "-"}`,
    );
  }

  console.log(`# ${LABEL} @ ${BASE.origin} (${KIND})`);
  for (const [n, p] of staticPaths) await measure(n, p, false);
  for (const [n, p] of apiPaths) await measure(n, p, true);

  // Event-loop responsiveness while a big response is being compressed.
  const probeTarget = KIND === "bignote" ? "/api/entities" : "/api/entities";
  async function probe(encoding) {
    const lat = [];
    let done = false;
    const p = req(probeTarget, { "Accept-Encoding": encoding }).then((r) => {
      done = true;
      return r;
    });
    while (!done) {
      const t0 = performance.now();
      await req("/api/health", { "Accept-Encoding": "identity" });
      lat.push(performance.now() - t0);
      await new Promise((r) => setTimeout(r, 30));
    }
    const big = await p;
    lat.sort((a, b) => a - b);
    return {
      encoding,
      bigMs: round(big.ms),
      bigWire: big.wire,
      probes: lat.length,
      healthMaxMs: round(lat[lat.length - 1] ?? 0),
      healthP95Ms: round(lat[Math.floor(lat.length * 0.95)] ?? 0),
    };
  }
  const probes = [];
  for (const enc of ["identity", "br", "gzip"]) probes.push(await probe(enc));

  // Correctness checks (headers, conditional GET, range, HEAD, uploads).
  const checks = {};
  const entry = staticPaths.find(([n]) => n.includes("index-*.js"))?.[1];
  const entryRes = await req(entry, { "Accept-Encoding": "br" });
  const etag = entryRes.headers["etag"];
  const notMod = await req(entry, { "Accept-Encoding": "br", "If-None-Match": etag });
  checks.asset = {
    path: entry,
    cc: entryRes.headers["cache-control"] || "",
    ce: entryRes.headers["content-encoding"] || "",
    vary: entryRes.headers.vary || "",
    website304: notMod.status,
    notModWire: notMod.wire,
    notModCe: notMod.headers["content-encoding"] || "",
    notModCc: notMod.headers["cache-control"] || "",
  };
  const head = await req(entry, { "Accept-Encoding": "br" }, "HEAD");
  checks.head = { status: head.status, wire: head.wire, ce: head.headers["content-encoding"] || "" };
  const rng = await req(entry, { "Accept-Encoding": "br", Range: "bytes=0-99" });
  checks.range = {
    status: rng.status,
    wire: rng.wire,
    ce: rng.headers["content-encoding"] || "",
    contentRange: rng.headers["content-range"] || "",
  };
  const indexEtag = index.headers["etag"];
  const index304 = await req("/", { "If-None-Match": indexEtag, "Accept-Encoding": "br" });
  checks.index = {
    cc: index.headers["cache-control"] || "",
    website304: index304.status,
    notModWire: index304.wire,
    notModCe: index304.headers["content-encoding"] || "",
  };
  const sw = await req("/sw.js", { "Accept-Encoding": "gzip" });
  const manifest = await req("/manifest.webmanifest", { "Accept-Encoding": "br" });
  checks.publicFiles = {
    sw: {
      cc: sw.headers["cache-control"] || "",
      ce: sw.headers["content-encoding"] || "",
      status: sw.status,
    },
    manifest: {
      cc: manifest.headers["cache-control"] || "",
      ce: manifest.headers["content-encoding"] || "",
      status: manifest.status,
    },
  };
  const spaFallback = await req("/notes", { "Accept-Encoding": "br" });
  checks.spaFallback = {
    status: spaFallback.status,
    cc: spaFallback.headers["cache-control"] || "",
    ce: spaFallback.headers["content-encoding"] || "",
    isHtml: spaFallback.decoded.toString().includes("<div id=\"root\">"),
  };
  // /uploads image must stay untouched; SVG may be compressed.
  checks.uploads = {};
  try {
    const uploadDir =
      process.env.UPLOADS_DIR ||
      path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "backend", "uploads");
    const files = fs.readdirSync(uploadDir).slice(0, 4);
    for (const f of files) {
      const r = await req(`/uploads/${f}`, { "Accept-Encoding": "br, gzip" });
      checks.uploads[f] = {
        status: r.status,
        type: r.headers["content-type"] || "",
        ce: r.headers["content-encoding"] || "",
        vary: r.headers.vary || "",
        wire: r.wire,
      };
    }
  } catch {
    /* no uploads dir in this env copy */
  }

  const out = { label: LABEL, base: BASE.origin, kind: KIND, rows, probes, checks };
  const file = path.join(OUT_DIR, `http-${LABEL}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log("probes:", JSON.stringify(probes));
  console.log("checks:", JSON.stringify(checks));
  console.log("wrote", file);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
