import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";
import { marked } from "marked";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const specPath = join(root, "specifications.md");
const indexPath = join(root, "index.html");

const SPEC_START = "<!-- SPEC:START -->";
const SPEC_END = "<!-- SPEC:END -->";

/** Splits YAML frontmatter from the Markdown body. */
function parseDocument(rawMarkdown) {
  const match = rawMarkdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return { meta: {}, content: rawMarkdown };
  return {
    meta: load(match[1]) || {},
    content: match[2],
  };
}

/** Generates a URL-safe slug from heading text for anchor links. */
function slugify(text) {
  return text
    .toLowerCase()
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

/** Strips raw Markdown tokens for clean plain-text labels. */
function cleanPlainText(text) {
  return text
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}

/** Escapes HTML special characters in metadata strings. */
function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Renders the specification body fragment (table of contents + article) that
 * is embedded inside the specification modal in index.html.
 */
function renderSpecificationBody(rawMarkdown) {
  const { meta, content } = parseDocument(rawMarkdown);
  const tocDepth = Number(meta["toc-depth"] ?? 3);
  const tocEntries = [];
  const usedSlugs = new Set();

  const renderer = new marked.Renderer();

  renderer.heading = function ({ tokens, depth }) {
    const rawText = tokens.map((token) => token.raw || token.text || "").join("");
    const plainText = cleanPlainText(rawText);
    const renderedHtml = this.parser.parseInline(tokens);

    const baseSlug = slugify(plainText) || "section";
    let slug = baseSlug;
    let counter = 1;
    while (usedSlugs.has(slug)) {
      slug = `${baseSlug}-${counter++}`;
    }
    usedSlugs.add(slug);

    if (meta.toc && depth <= tocDepth) {
      tocEntries.push({ depth, id: slug, html: renderedHtml });
    }

    return `<h${depth} id="${slug}" class="scroll-mt">${renderedHtml}</h${depth}>\n`;
  };

  renderer.table = function (token) {
    let headerHtml = "<thead><tr>";
    for (const cell of token.header) {
      const alignClass = cell.align ? ` class="text-${cell.align}"` : "";
      headerHtml += `<th scope="col"${alignClass}>${this.parser.parseInline(cell.tokens)}</th>`;
    }
    headerHtml += "</tr></thead>";

    let bodyHtml = "<tbody>";
    for (const row of token.rows) {
      bodyHtml += "<tr>";
      for (const cell of row) {
        const alignClass = cell.align ? ` class="text-${cell.align}"` : "";
        bodyHtml += `<td${alignClass}>${this.parser.parseInline(cell.tokens)}</td>`;
      }
      bodyHtml += "</tr>";
    }
    bodyHtml += "</tbody>";

    return `<div class="table-responsive">\n<table>\n${headerHtml}\n${bodyHtml}\n</table>\n</div>\n`;
  };

  renderer.blockquote = function ({ tokens }) {
    const body = this.parser.parse(tokens);
    return `<blockquote>\n${body}</blockquote>\n`;
  };

  marked.use({ renderer, gfm: true });
  const articleHtml = marked
    .parse(content)
    .replace(/(src|href)="public\//g, '$1="/');

  let tocHtml = "";
  if (meta.toc && tocEntries.length > 0) {
    const title = escapeHtml(meta["toc-title"] || "Table of Contents");
    const links = tocEntries
      .map(
        (entry) =>
          `<a class="spec-toc-link spec-toc-depth-${entry.depth}" href="#${entry.id}">${entry.html}</a>`,
      )
      .join("\n");

    tocHtml = `<aside class="spec-toc" aria-label="Table of contents">
  <h2 class="spec-toc-title">${title}</h2>
  <nav id="TOC" class="spec-toc-nav">
${links}
  </nav>
</aside>
`;
  }

  const layoutClass = tocHtml ? "spec-layout" : "spec-layout spec-layout-single";
  return `<div class="${layoutClass}">
${tocHtml}<article class="spec-content prose">
${articleHtml}</article>
</div>`;
}

const markdown = readFileSync(specPath, "utf8");
const specBody = renderSpecificationBody(markdown);
const index = readFileSync(indexPath, "utf8");
const startAt = index.indexOf(SPEC_START);
const endAt = index.indexOf(SPEC_END);

if (startAt === -1 || endAt === -1 || endAt < startAt) {
  throw new Error("SPEC:START / SPEC:END markers are missing from index.html.");
}

const nextIndex =
  index.slice(0, startAt + SPEC_START.length) +
  "\n" +
  specBody +
  "\n" +
  index.slice(endAt);

writeFileSync(indexPath, nextIndex);
console.log("Updated index.html from specifications.md using marked.");
