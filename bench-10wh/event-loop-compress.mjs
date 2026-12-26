// Isolates the middleware's own event-loop cost: serves a pre-built 24 MB
// buffer (so no JSON serialization / ETag work is involved) and samples
// event-loop lag with a 5 ms interval on the server while the response streams.
// Usage: node bench-10wh/event-loop-compress.mjs
import http from "node:http";
import zlib from "node:zlib";
import { compression } from "../backend/compress.js";

const BODY = Buffer.from(
  JSON.stringify(
    Array.from({ length: 60000 }, (_, i) => ({
      id: `row-${i}`,
      title: `Item ${i} ${"lorem ipsum dolor sit amet ".repeat(6)}`,
      n: i,
    })),
  ),
);

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  compression()(req, res, () => {});
  const enc = url.searchParams.get("enc") || "identity";
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Content-Length", BODY.length);
  if (enc === "identity") res.removeHeader("Content-Encoding");
  res.end(BODY);
});

function get(port, path, headers) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const r = http.request(
      { port, path, headers, agent: false },
      (res) => {
        let wire = 0;
        let first = null;
        res.on("data", (c) => {
          if (first == null) first = performance.now() - t0;
          wire += c.length;
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            ce: res.headers["content-encoding"] || "",
            wire,
            ttfb: +first.toFixed(1),
            total: +(performance.now() - t0).toFixed(1),
          }),
        );
      },
    );
    r.on("error", reject);
    r.end();
  });
}

async function run(accept) {
  let maxLag = 0;
  let ticks = 0;
  let last = performance.now();
  const iv = setInterval(() => {
    const now = performance.now();
    maxLag = Math.max(maxLag, now - last - 5);
    last = now;
    ticks++;
  }, 5);
  // Also measure a timer scheduled immediately after the response is kicked off.
  const r = await get(
    server.address().port,
    "/?enc=" + accept,
    accept === "identity" ? {} : { "Accept-Encoding": accept },
  );
  clearInterval(iv);
  return { accept, ...r, rawBytes: BODY.length, ratio: +(BODY.length / Math.max(1, r.wire)).toFixed(1), lagMaxMs: +maxLag.toFixed(1), ticks };
}

const result = await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
console.log(`body=${BODY.length} bytes`);
for (const enc of ["identity", "gzip", "br"]) {
  const r = await run(enc);
  console.log(JSON.stringify(r));
}
server.close();
