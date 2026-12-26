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

function walk(node) {
  const parts = [];
  if (!node) return "";
  if (node.text) parts.push(node.text);
  if (node.content) {
    for (const child of node.content) parts.push(walk(child));
  }
  return parts.filter(Boolean).join(" ");
}
