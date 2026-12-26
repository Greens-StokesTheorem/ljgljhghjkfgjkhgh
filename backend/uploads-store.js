import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  rmSync,
  existsSync,
} from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const UPLOAD_DIR = path.join(__dirname, "uploads");

const UPLOAD_FILE_RE = /[a-z0-9-]+\.(png|jpg|jpeg|gif|webp|svg|avif)/i;

export function ensureUploadDir() {
  mkdirSync(UPLOAD_DIR, { recursive: true });
}

// Collect unique /uploads/<file> references from an entity content string.
export function scanUploadRefs(content) {
  const refs = new Set();
  if (!content || typeof content !== "string") return refs;
  const re = /\/uploads\/([a-z0-9-]+\.(?:png|jpg|jpeg|gif|webp|svg|avif))/gi;
  let m;
  while ((m = re.exec(content)) !== null) refs.add(m[1]);
  return refs;
}

// Collect the /uploads/<file> reference from an entity cover URL, if it is a
// local upload (external URLs are ignored). Covers are stored in the `cover`
// column, not in content, so content-only scans silently drop them.
export function scanCoverRef(cover) {
  if (!cover || typeof cover !== "string") return null;
  const m = /\/uploads\/([a-z0-9-]+\.(?:png|jpg|jpeg|gif|webp|svg|avif))/i.exec(
    cover,
  );
  const name = m ? m[1] : null;
  return name && isSafeUploadName(name) ? name : null;
}

export function isSafeUploadName(name) {
  return (
    typeof name === "string" && UPLOAD_FILE_RE.test(name) && !name.includes("/")
  );
}

export function readUpload(name) {
  if (!isSafeUploadName(name)) return null;
  const p = path.join(UPLOAD_DIR, name);
  if (!existsSync(p)) return null;
  try {
    return readFileSync(p);
  } catch {
    return null;
  }
}

export function writeUpload(name, data) {
  ensureUploadDir();
  writeFileSync(path.join(UPLOAD_DIR, name), data);
}

export function listUploadFiles() {
  ensureUploadDir();
  try {
    return readdirSync(UPLOAD_DIR).filter(isSafeUploadName);
  } catch {
    return [];
  }
}

export function clearUploads() {
  for (const f of listUploadFiles()) {
    try {
      rmSync(path.join(UPLOAD_DIR, f), { force: true });
    } catch {}
  }
}
