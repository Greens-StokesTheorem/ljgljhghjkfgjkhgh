// Convert a TipTap/ProseMirror JSON doc to Markdown (for export + vault mode).

export function jsonToMarkdown(content) {
  let doc = content;
  if (typeof content === "string") {
    try {
      doc = JSON.parse(content);
    } catch {
      return content;
    }
  }
  if (!doc || doc.type !== "doc" || !Array.isArray(doc.content)) return "";
  return doc.content
    .map((node) => block(node))
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function block(node) {
  switch (node.type) {
    case "paragraph":
      return inline(node);
    case "heading":
      return `${"#".repeat(node.attrs?.level || 1)} ${inline(node)}`;
    case "bulletList":
      return node.content.map((li) => `- ${listItem(li)}`).join("\n");
    case "orderedList":
      return node.content
        .map((li, i) => `${i + 1}. ${listItem(li)}`)
        .join("\n");
    case "taskList":
      return node.content
        .map((li) => `- [${li.attrs?.checked ? "x" : " "}] ${listItem(li)}`)
        .join("\n");
    case "blockquote":
      return inline(node)
        .split("\n")
        .map((l) => `> ${l}`)
        .join("\n");
    case "codeBlock":
      return `\`\`\`${node.attrs?.language || ""}\n${node.content?.[0]?.text || ""}\n\`\`\``;
    case "horizontalRule":
      return "---";
    case "image":
      return `![${node.attrs?.alt || ""}](${node.attrs?.src || ""})`;
    case "table":
      return table(node);
    case "callout":
      return `> **${(node.attrs?.kind || "info").toUpperCase()}**\n> ${inline(node)}`;
    case "details":
      return details(node);
    case "databaseView":
      return "<!-- database -->";
    case "entityChip":
      return `[[${node.attrs?.title || ""}]]`;
    case "embeddedPage":
      return `> 🔗 **${node.attrs?.title || "Embedded page"}**`;
    default:
      return node.content
        ? node.content.map((c) => block(c)).join("\n\n")
        : inline(node);
  }
}

function listItem(li) {
  const paras = (li.content || [])
    .filter((n) => n.type === "paragraph")
    .map((p) => inline(p));
  return paras.join(" ");
}

function inline(node) {
  if (!node) return "";
  if (node.type === "text") {
    let text = node.text || "";
    if (node.marks) {
      for (const m of node.marks) {
        if (m.type === "bold") text = `**${text}**`;
        else if (m.type === "italic") text = `*${text}*`;
        else if (m.type === "code") text = `\`${text}\``;
        else if (m.type === "strike") text = `~~${text}~~`;
        else if (m.type === "link") text = `[${text}](${m.attrs?.href || ""})`;
      }
    }
    return text;
  }
  if (node.type === "image") {
    return `![${node.attrs?.alt || ""}](${node.attrs?.src || ""})`;
  }
  if (node.type === "hardBreak") return "\n";
  if (node.content) return node.content.map((c) => inline(c)).join("");
  return "";
}

function table(node) {
  const rows = [];
  for (const row of node.content || []) {
    if (row.type !== "tableRow") continue;
    const cells = (row.content || [])
      .filter((c) => c.type === "tableHeader" || c.type === "tableCell")
      .map((c) => inline(c).replace(/\|/g, "\\|").trim());
    rows.push(cells);
  }
  if (rows.length === 0) return "";
  const header = rows[0];
  const sep = header.map(() => "---").join(" | ");
  const body = rows
    .slice(1)
    .map((r) => r.join(" | "))
    .join("\n");
  return `| ${header.join(" | ")} |\n| ${sep} |\n| ${body} |`;
}

function details(node) {
  const summary = node.content?.find((c) => c.type === "detailsSummary");
  const body = node.content?.filter((c) => c.type !== "detailsSummary");
  const lines = [`<details>`];
  if (summary) lines.push(`<summary>${inline(summary)}</summary>`);
  if (body) lines.push(body.map((b) => block(b)).join("\n\n"));
  lines.push("</details>");
  return lines.join("\n");
}
