// Edge-case regression tests for backend/compress.js (no deps beyond Node).
// Run: node bench-10wh/test-compress.mjs
import http from "node:http";
import zlib from "node:zlib";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import {
  compression,
  negotiateEncoding,
  isCompressibleType,
} from "../backend/compress.js";

const results = [];
function test(name, fn) {
  results.push({ name, fn });
}

test("negotiateEncoding", () => {
  assert.equal(negotiateEncoding(undefined), null);
  assert.equal(negotiateEncoding("identity"), null);
  assert.equal(negotiateEncoding("gzip"), "gzip");
  assert.equal(negotiateEncoding("br"), "br");
  assert.equal(negotiateEncoding("gzip, deflate, br"), "br");
  assert.equal(negotiateEncoding("br;q=0.5, gzip;q=1"), "gzip");
  assert.equal(negotiateEncoding("br;q=0, gzip"), "gzip");
  assert.equal(negotiateEncoding("gzip;q=0, br;q=0"), null);
  assert.equal(negotiateEncoding("gzip;q=0, br;q=0, *"), null);
  assert.equal(negotiateEncoding("*"), "br");
  assert.equal(negotiateEncoding("deflate"), null);
  assert.equal(negotiateEncoding("gzip;q=0, *;q=0.5"), "br");
  assert.equal(negotiateEncoding("x-gzip"), "gzip");
});

test("isCompressibleType", () => {
  for (const t of [
    "application/json; charset=utf-8",
    "text/html; charset=UTF-8",
    "text/css",
    "text/javascript",
    "application/javascript",
    "image/svg+xml",
    "application/manifest+json",
    "application/xml",
    "text/plain",
  ])
    assert.equal(isCompressibleType(t), true, t);
  for (const t of [
    "image/png",
    "image/jpeg",
    "application/octet-stream",
    "application/zip",
    "text/event-stream",
    undefined,
    "",
  ])
    assert.equal(isCompressibleType(t), false, String(t));
});

const BIG = { rows: Array.from({ length: 300 }, (_, i) => `row ${i} ${"lorem ipsum ".repeat(4)}`) };
const BIG_STR = JSON.stringify(BIG);

const app = (req, res, next) => next();
const server = http.createServer((req, res) => {
  compression()(req, res, () => {});
  const url = new URL(req.url, "http://x");
  switch (url.pathname) {
    case "/json":
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(BIG_STR);
    case "/small":
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ ok: true }));
    case "/chunked-under":
      res.setHeader("Content-Type", "application/json");
      res.write('{"a":');
      res.write("1");
      return res.end("}");
    case "/chunked-big": {
      res.setHeader("Content-Type", "application/json");
      const parts = [];
      for (let i = 0; i < 5; i++) {
        const s = JSON.stringify({ i, text: "abc ".repeat(400) });
        parts.push(s);
        res.write(s);
      }
      return res.end();
    }
    case "/with-length": {
      res.setHeader("Content-Type", "text/plain");
      res.setHeader("Content-Length", Buffer.byteLength(BIG_STR));
      res.write(BIG_STR.slice(0, 5000));
      return res.end(BIG_STR.slice(5000));
    }
    case "/already-encoded": {
      const body = zlib.gzipSync(BIG_STR);
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Content-Length", body.length);
      return res.end(body);
    }
    case "/no-transform":
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Cache-Control", "public, no-transform");
      return res.end(BIG_STR);
    case "/image":
      res.setHeader("Content-Type", "image/png");
      return res.end(crypto.randomBytes(4096));
    case "/204":
      res.statusCode = 204;
      res.setHeader("Content-Type", "application/json");
      return res.end();
    case "/304":
      res.statusCode = 304;
      res.setHeader("Content-Type", "application/json");
      return res.end();
    case "/redirect":
      res.statusCode = 301;
      res.setHeader("Location", "/json");
      res.setHeader("Content-Type", "text/html");
      return res.end("<a href='/json'>moved</a> ".repeat(60));
    case "/existing-vary":
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Vary", "Origin");
      return res.end(BIG_STR);
    case "/range": {
      const body = crypto.randomBytes(8192).toString("hex");
      res.statusCode = 206;
      res.setHeader("Content-Type", "text/plain");
      res.setHeader("Content-Range", "bytes 0-99/16384");
      res.setHeader("Content-Length", 100);
      return res.end(body.slice(0, 100));
    }
    case "/head":
      res.setHeader("Content-Type", "application/json");
      return res.end(BIG_STR);
    case "/stream-huge": {
      res.setHeader("Content-Type", "application/json");
      const block = JSON.stringify({ chunk: "x".repeat(1024) + " lattice " }) + "\n";
      for (let i = 0; i < 6000; i++) res.write(block); // ~6.5 MB
      return res.end();
    }
    case "/abort": {
      res.setHeader("Content-Type", "application/json");
      const block = "y".repeat(65536) + "\n";
      let n = 0;
      const timer = setInterval(() => {
        if (res.destroyed || n++ > 500) return clearInterval(timer);
        res.write(block);
      }, 1);
      return;
    }
    case "/writehead":
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(BIG_STR);
    case "/double": {
      // second compression instance must be a no-op
      compression()(req, res, () => {});
      res.setHeader("Content-Type", "application/json");
      return res.end(BIG_STR);
    }
    case "/error":
      res.statusCode = 500;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end("<h1>Error</h1>" + "<p>stack trace line</p>".repeat(60));
    default:
      res.statusCode = 404;
      return res.end("nope");
  }
});

function request(port, path, { method = "GET", headers = {}, onResponse } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ port, path, method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        let body = Buffer.concat(chunks);
        const ce = res.headers["content-encoding"];
        let decoded = body;
        if (ce === "gzip") decoded = zlib.gunzipSync(body);
        else if (ce === "br") decoded = zlib.brotliDecompressSync(body);
        resolve({ status: res.statusCode, headers: res.headers, body: decoded, wire: body.length });
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

async function main() {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  server.keepAliveTimeout = 1000;

  test("json: br / gzip / identity + Vary + decode", async () => {
    const br = await request(port, "/json", { headers: { "Accept-Encoding": "gzip, br" } });
    assert.equal(br.headers["content-encoding"], "br");
    assert.match(br.headers.vary, /Accept-Encoding/i);
    assert.equal(Buffer.compare(br.body, Buffer.from(BIG_STR)), 0);
    assert.ok(br.wire < BIG_STR.length / 3, `br wire ${br.wire} vs ${BIG_STR.length}`);
    assert.equal(br.headers["content-length"], undefined);

    const gz = await request(port, "/json", { headers: { "Accept-Encoding": "gzip" } });
    assert.equal(gz.headers["content-encoding"], "gzip");
    assert.equal(Buffer.compare(gz.body, Buffer.from(BIG_STR)), 0);

    const id = await request(port, "/json", { headers: { "Accept-Encoding": "identity" } });
    assert.equal(id.headers["content-encoding"], undefined);
    assert.match(id.headers.vary, /Accept-Encoding/i);
    assert.equal(Buffer.compare(id.body, Buffer.from(BIG_STR)), 0);

    const none = await request(port, "/json");
    assert.equal(none.headers["content-encoding"], undefined);
    assert.equal(Buffer.compare(none.body, Buffer.from(BIG_STR)), 0);
  });

  test("small body stays identity and gets Vary", async () => {
    const r = await request(port, "/small", { headers: { "Accept-Encoding": "br, gzip" } });
    assert.equal(r.headers["content-encoding"], undefined);
    assert.match(r.headers.vary, /Accept-Encoding/i);
    assert.equal(r.body.toString(), JSON.stringify({ ok: true }));
  });

  test("chunked unknown length below threshold -> identity", async () => {
    const r = await request(port, "/chunked-under", { headers: { "Accept-Encoding": "br" } });
    assert.equal(r.headers["content-encoding"], undefined);
    assert.match(r.headers.vary, /Accept-Encoding/i);
    assert.equal(r.body.toString(), '{"a":1}');
  });

  test("chunked unknown length above threshold -> compressed", async () => {
    const r = await request(port, "/chunked-big", { headers: { "Accept-Encoding": "gzip, br" } });
    assert.equal(r.headers["content-encoding"], "br");
    const expected = Array.from({ length: 5 }, (_, i) =>
      JSON.stringify({ i, text: "abc ".repeat(400) }),
    ).join("");
    assert.equal(r.body.toString(), expected);
    const g = await request(port, "/chunked-big", { headers: { "Accept-Encoding": "gzip" } });
    assert.equal(g.headers["content-encoding"], "gzip");
    assert.equal(g.body.toString(), expected);
  });

  test("known Content-Length body compresses across writes", async () => {
    const r = await request(port, "/with-length", { headers: { "Accept-Encoding": "br" } });
    assert.equal(r.headers["content-encoding"], "br");
    assert.equal(r.headers["content-length"], undefined);
    assert.equal(r.body.toString(), BIG_STR);
  });

  test("already-encoded response is untouched", async () => {
    const raw = zlib.gzipSync(BIG_STR);
    const r = await request(port, "/already-encoded", { headers: { "Accept-Encoding": "br, gzip" } });
    assert.equal(r.headers["content-encoding"], "gzip");
    assert.equal(r.wire, raw.length); // not double compressed
    assert.equal(r.body.toString(), BIG_STR);
  });

  test("no-transform is respected", async () => {
    const r = await request(port, "/no-transform", { headers: { "Accept-Encoding": "br" } });
    assert.equal(r.headers["content-encoding"], undefined);
    assert.equal(r.body.toString(), BIG_STR);
  });

  test("image/png is untouched and gets no Vary", async () => {
    const r = await request(port, "/image", { headers: { "Accept-Encoding": "br, gzip" } });
    assert.equal(r.headers["content-encoding"], undefined);
    assert.equal(r.headers.vary, undefined);
    assert.equal(r.body.length, 4096);
  });

  test("204/304/HEAD are not encoded", async () => {
    for (const p of ["/204", "/304"]) {
      const r = await request(port, p, { headers: { "Accept-Encoding": "br" } });
      assert.equal(r.status, p === "/204" ? 204 : 304);
      assert.equal(r.headers["content-encoding"], undefined);
      assert.equal(r.wire, 0);
    }
    const h = await request(port, "/head", { method: "HEAD", headers: { "Accept-Encoding": "br" } });
    assert.equal(h.status, 200);
    assert.equal(h.headers["content-encoding"], undefined);
    assert.equal(h.wire, 0);
  });

  test("301 redirect body compresses", async () => {
    const r = await request(port, "/redirect", { headers: { "Accept-Encoding": "gzip" } });
    assert.equal(r.status, 301);
    assert.equal(r.headers.location, "/json");
    assert.equal(r.headers["content-encoding"], "gzip");
    assert.equal(r.body.toString(), "<a href='/json'>moved</a> ".repeat(60));
  });

  test("existing Vary is preserved and extended", async () => {
    const r = await request(port, "/existing-vary", { headers: { "Accept-Encoding": "br" } });
    assert.equal(r.headers.vary, "Origin, Accept-Encoding");
  });

  test("206 Range response untouched", async () => {
    const r = await request(port, "/range", {
      headers: { "Accept-Encoding": "br", Range: "bytes=0-99" },
    });
    assert.equal(r.status, 206);
    assert.equal(r.headers["content-encoding"], undefined);
    assert.equal(r.wire, 100);
  });

  test("6.5MB streamed body round-trips (backpressure)", async () => {
    const r = await request(port, "/stream-huge", { headers: { "Accept-Encoding": "br" } });
    assert.equal(r.headers["content-encoding"], "br");
    const block = JSON.stringify({ chunk: "x".repeat(1024) + " lattice " }) + "\n";
    assert.equal(r.body.length, Buffer.byteLength(block) * 6000);
    assert.ok(r.wire < r.body.length / 10, `wire ${r.wire} vs ${r.body.length}`);
    assert.equal(r.body.subarray(0, block.length).toString(), block);
    assert.equal(
      r.body.subarray(r.body.length - block.length).toString(),
      block,
    );
  });

  test("client abort mid-stream does not crash the server", async () => {
    await new Promise((resolve) => {
      const req = http.request({ port, path: "/abort", headers: { "Accept-Encoding": "br" } });
      req.on("response", (res) => {
        res.once("data", () => {
          req.destroy();
          resolve();
        });
      });
      req.on("error", () => resolve());
      req.end();
    });
    await new Promise((r) => setTimeout(r, 150));
    const ok = await request(port, "/json", { headers: { "Accept-Encoding": "br" } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.toString(), BIG_STR);
  });

  test("direct writeHead path stays safe (no crash / no corrupt body)", async () => {
    const r = await request(port, "/writehead", { headers: { "Accept-Encoding": "br" } });
    assert.equal(r.status, 200);
    assert.equal(r.body.toString(), BIG_STR);
  });

  test("double-mounted middleware still encodes once", async () => {
    const r = await request(port, "/double", { headers: { "Accept-Encoding": "br" } });
    assert.equal(r.headers["content-encoding"], "br");
    assert.equal(r.body.toString(), BIG_STR);
  });

  test("500 HTML error body compresses", async () => {
    const r = await request(port, "/error", { headers: { "Accept-Encoding": "br" } });
    assert.equal(r.status, 500);
    assert.equal(r.headers["content-encoding"], "br");
    assert.ok(r.body.toString().startsWith("<h1>Error</h1>"));
  });

  let failed = 0;
  for (const t of results) {
    try {
      await t.fn();
      console.log(`ok   ${t.name}`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${t.name}: ${e.message}`);
    }
  }
  server.close();
  console.log(failed ? `${failed} failed` : `all ${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main();
