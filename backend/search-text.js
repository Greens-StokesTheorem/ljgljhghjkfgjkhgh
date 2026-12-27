// Extract a plain-text string from a TipTap/ProseMirror content JSON (or a
// markdown string) for indexing into FTS. Only text nodes are collected.
export function extractSearchText(content) {
  if (!content) return "";
  if (typeof content === "string") {
    try {
      const parsed = JSON.parse(content);
      if (parsed && typeof parsed === "object") return walk(parsed);
    } catch {}
    // Fall back to treating it as raw markdown-ish text.
    return content
      .replace(/[#*_`>\[\]()!-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  if (content && typeof content === "object") return walk(content);
  return "";
}

// Cached list-projection fields derived from note content: a short plain-text
// excerpt (same text the Notes cards show) and the first image src.
export function extractPreviewInfo(content) {
  let doc = null;
  if (typeof content === "string") {
    try {
      const parsed = JSON.parse(content);
      if (parsed && typeof parsed === "object") doc = parsed;
    } catch {}
  } else if (content && typeof content === "object") {
    doc = content;
  }
  if (doc) {
    return {
      excerpt: walk(doc).slice(0, 200),
      first_image: firstImage(doc),
    };
  }
  if (typeof content === "string") {
    return {
      excerpt: content.replace(/<[^>]+>/g, "").slice(0, 200),
      first_image: null,
    };
  }
  return { excerpt: "", first_image: null };
}

function firstImage(node) {
  if (!node || typeof node !== "object") return null;
  if (node.type === "image" && node.attrs?.src) return String(node.attrs.src);
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      const src = firstImage(child);
      if (src) return src;
    }
  }
  return null;
}

function walk(node) {
  const parts = [];
  if (!node) return "";
  if (node.text) parts.push(node.text);
  if (node.content) {
    for (const child of node.content) parts.push(walk(child));
  }
  return parts.filter(Boolean).join(" ");
}
