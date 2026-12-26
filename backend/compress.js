// Zero-dependency streaming response compression (brotli / gzip) built on
// Node's zlib. Works for res.json/res.send (API) as well as express.static /
// res.sendFile streamed bodies. Skips non-compressible types (/uploads images,
// .db backups), tiny bodies (< 1 KB), HEAD/204/304/206/Range replies and
// responses that already carry a Content-Encoding.
import zlib from "zlib";

const THRESHOLD = 1024;
const GZIP_LEVEL = 6;
// Streaming brotli: q9 costs about the same wall-clock as gzip -6 on the
// multi-MB JSON payloads here (zlib runs off the event loop) while producing
// ~4x smaller bodies (53 MB /api/entities → ~1.17 MB vs ~4.77 MB gzip);
// text mode matches the JSON/JS/CSS/HTML payloads we serve.
const BROTLI_QUALITY = 9;

export function isCompressibleType(value) {
  if (!value) return false;
  const mime = String(value).split(";")[0].trim().toLowerCase();
  if (mime === "text/event-stream") return false;
  if (mime.startsWith("text/")) return true;
  if (mime === "image/svg+xml") return true;
  if (mime === "application/json" || mime.endsWith("+json")) return true;
  if (mime === "application/javascript" || mime === "application/ecmascript")
    return true;
  if (mime === "application/xml" || mime.endsWith("+xml")) return true;
  if (mime === "application/wasm") return true;
  return false;
}

// Pick "br" or "gzip" from an Accept-Encoding header, honouring q-values and
// "*". Returns null for identity-only / missing headers.
export function negotiateEncoding(header) {
  if (!header) return null;
  const weights = new Map();
  let wildcard = null;
  for (const part of String(header).split(",")) {
    const [rawName, ...params] = part.trim().split(";");
    const name = rawName.trim().toLowerCase();
    if (!name) continue;
    let q = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(p);
      if (m) q = parseFloat(m[1]);
    }
    if (name === "*") wildcard = q;
    else weights.set(name, q);
  }
  const weight = (name) => (weights.has(name) ? weights.get(name) : wildcard);
  const br = weight("br");
  const gzip = weight("gzip") ?? weight("x-gzip");
  if (br != null && br > 0 && (gzip == null || br >= gzip)) return "br";
  if (gzip != null && gzip > 0) return "gzip";
  return null;
}

function appendVary(res, field) {
  const prev = res.getHeader("Vary");
  if (!prev) {
    res.setHeader("Vary", field);
    return;
  }
  const list = Array.isArray(prev) ? prev.join(", ") : String(prev);
  if (/(^|,)\s*\*\s*($|,)/.test(list)) return;
  if (list.toLowerCase().split(",").some((v) => v.trim() === field.toLowerCase()))
    return;
  res.setHeader("Vary", `${list}, ${field}`);
}

function byteLength(chunk, encoding) {
  if (chunk == null) return 0;
  if (typeof chunk === "string")
    return Buffer.byteLength(chunk, typeof encoding === "string" ? encoding : "utf8");
  return chunk.length ?? chunk.byteLength ?? 0;
}

function toBuffer(chunk, encoding) {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (typeof chunk === "string")
    return Buffer.from(chunk, typeof encoding === "string" ? encoding : "utf8");
  if (chunk instanceof Uint8Array)
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return Buffer.from(String(chunk));
}

export function compression(opts = {}) {
  const threshold = opts.threshold ?? THRESHOLD;

  return function compressionMiddleware(req, res, next) {
    if (res._ssCompression) return next();
    res._ssCompression = true;

    const origWrite = res.write;
    const origEnd = res.end;
    let state = "undecided"; // "undecided" | "identity" | "compressing"
    let stream = null;
    let pending = [];
    let pendingLen = 0;
    let pendingEncoding = null;
    let finished = false;

    function eligible() {
      if (res.headersSent) return false;
      const status = res.statusCode;
      if (status < 200 || status === 204 || status === 205 || status === 304)
        return false;
      if (status === 206 || req.headers.range) return false;
      if (req.method === "HEAD") return false;
      if (res.getHeader("Content-Encoding")) return false;
      if (res.getHeader("Content-Range")) return false;
      const cc = res.getHeader("Cache-Control");
      if (cc && /(^|,)\s*no-transform\s*($|,)/i.test(String(cc))) return false;
      if (!isCompressibleType(res.getHeader("Content-Type"))) return false;
      return true;
    }

    function knownLength() {
      const raw = res.getHeader("Content-Length");
      if (raw == null) return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    }

    // Decide how the response will be encoded. Returns "identity",
    // "compressing", or "undecided" (eligible with unknown length: buffer up
    // to `threshold` bytes before deciding).
    function prepare() {
      if (state !== "undecided") return state;
      if (!eligible()) {
        state = "identity";
        return state;
      }
      const encoding = negotiateEncoding(req.headers["accept-encoding"]);
      const len = knownLength();
      if (!encoding || (len != null && len < threshold)) {
        appendVary(res, "Accept-Encoding");
        state = "identity";
        return state;
      }
      if (len == null) {
        pendingEncoding = encoding;
        return "undecided";
      }
      startCompress(encoding, len);
      return state;
    }

    function startCompress(encoding, knownLen) {
      state = "compressing";
      res.setHeader("Content-Encoding", encoding);
      res.removeHeader("Content-Length");
      appendVary(res, "Accept-Encoding");

      if (encoding === "br") {
        const params = {
          [zlib.constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY,
          [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
        };
        if (knownLen) params[zlib.constants.BROTLI_PARAM_SIZE_HINT] = knownLen;
        stream = zlib.createBrotliCompress({ params });
      } else {
        stream = zlib.createGzip({ level: GZIP_LEVEL });
      }

      stream.on("data", (chunk) => {
        if (finished) return;
        if (!origWrite.call(res, chunk)) {
          stream.pause();
          res.once("drain", () => {
            if (stream && !stream.destroyed) stream.resume();
          });
        }
      });
      stream.on("end", () => {
        if (finished) return;
        finished = true;
        origEnd.call(res);
      });
      stream.on("error", (err) => {
        if (!finished) res.destroy(err);
      });
      res.on("close", () => {
        if (stream && !stream.writableEnded) stream.destroy();
      });

      const buffered = pending;
      pending = [];
      pendingLen = 0;
      for (const [chunk, enc, cb] of buffered) {
        stream.write(toBuffer(chunk, enc), cb);
      }
    }

    function writeCompressed(chunk, encoding, callback) {
      if (chunk == null || chunk.length === 0) {
        if (callback) callback();
        return true;
      }
      stream.write(toBuffer(chunk, encoding), callback);
      return true;
    }

    function identityFlush(chunk, encoding, callback) {
      for (const [c, enc, cb] of pending) origWrite.call(res, c, enc, cb);
      pending = [];
      pendingLen = 0;
      return origEnd.call(res, chunk, encoding, callback);
    }

    res.write = function write(chunk, encoding, callback) {
      if (typeof encoding === "function") {
        callback = encoding;
        encoding = undefined;
      }
      if (state === "compressing")
        return writeCompressed(chunk, encoding, callback);
      if (state === "identity")
        return origWrite.call(res, chunk, encoding, callback);
      if (chunk == null || chunk.length === 0) {
        if (callback) callback();
        return true;
      }
      const decision = prepare();
      if (decision === "identity")
        return origWrite.call(res, chunk, encoding, callback);
      if (decision === "compressing")
        return writeCompressed(chunk, encoding, callback);
      // Unknown length and eligible: hold chunks until we hit the threshold.
      pending.push([chunk, encoding, callback]);
      pendingLen += byteLength(chunk, encoding);
      if (pendingLen >= threshold) startCompress(pendingEncoding, pendingLen);
      return true;
    };

    res.end = function end(chunk, encoding, callback) {
      if (typeof chunk === "function") {
        callback = chunk;
        chunk = undefined;
        encoding = undefined;
      } else if (typeof encoding === "function") {
        callback = encoding;
        encoding = undefined;
      }
      if (state === "identity")
        return origEnd.call(res, chunk, encoding, callback);
      if (state === "compressing") {
        if (chunk != null && chunk.length !== 0)
          writeCompressed(chunk, encoding);
        if (callback) res.once("finish", callback);
        stream.end();
        return res;
      }
      if (chunk == null) {
        // No body at all: nothing worth compressing.
        state = "identity";
        return identityFlush(chunk, encoding, callback);
      }
      const total = pendingLen + byteLength(chunk, encoding);
      const decision0 = eligible();
      const encodingAlgo = decision0
        ? negotiateEncoding(req.headers["accept-encoding"])
        : null;
      if (encodingAlgo && total >= threshold) {
        startCompress(encodingAlgo, total);
        writeCompressed(chunk, encoding);
        if (callback) res.once("finish", callback);
        stream.end();
        return res;
      }
      if (decision0) appendVary(res, "Accept-Encoding");
      state = "identity";
      return identityFlush(chunk, encoding, callback);
    };

    next();
  };
}

export default compression;
