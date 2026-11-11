/** Formatted clipboard content as markdown source, so a paste from a web page or
 *  a document keeps its links, lists, headings, code and tables as text the
 *  model can read. The composer stays plain text: this writes characters, it
 *  does not show formatting. */

/** Larger clipboard HTML is pasted as its plain text: parsing it would stall typing. */
const MAX_HTML_LENGTH = 200_000;
/** Without one of these the plain text already says everything. */
const STRUCTURE = "a[href], ul, ol, h1, h2, h3, h4, h5, h6, pre, table, blockquote";
const SKIPPED = new Set([
  "SCRIPT",
  "STYLE",
  "META",
  "LINK",
  "HEAD",
  "TITLE",
  "NOSCRIPT",
  "TEMPLATE"
]);
const BLOCKS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DETAILS",
  "DIV",
  "DL",
  "DT",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "UL"
]);

/** Undefined when the clipboard holds no structure worth keeping; the caller
 *  then pastes the plain text. */
export function clipboardMarkdown(data: DataTransfer): string | undefined {
  const html = data.getData("text/html");
  if (html.length === 0 || html.length > MAX_HTML_LENGTH) return undefined;
  const body = new DOMParser().parseFromString(html, "text/html").body;
  if (body.querySelector(STRUCTURE) === null) return undefined;
  const text = blocksIn(body).join("\n\n");
  return text.length === 0 ? undefined : text;
}

function blocksIn(parent: Node): string[] {
  const out: string[] = [];
  let run = "";
  const flush = () => {
    const text = tidy(run);
    if (text.length > 0) out.push(text);
    run = "";
  };
  for (const child of parent.childNodes) {
    if (child instanceof HTMLElement && BLOCKS.has(child.tagName)) {
      flush();
      out.push(...block(child));
    } else run += inline(child);
  }
  flush();
  return out;
}

function block(el: HTMLElement): string[] {
  const heading = /^H([1-6])$/.exec(el.tagName);
  if (heading) {
    const text = oneLine(el);
    return text.length === 0 ? [] : [`${"#".repeat(Number(heading[1]))} ${text}`];
  }
  switch (el.tagName) {
    case "UL":
    case "OL": {
      const items = list(el);
      return items.length === 0 ? [] : [items];
    }
    case "PRE":
      return [fence(el)];
    case "BLOCKQUOTE":
      return quoteBlock(blocksIn(el).join("\n\n"));
    case "TABLE":
      return table(el);
    case "HR":
      return ["---"];
    default:
      return blocksIn(el);
  }
}

function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? "").replace(/\s+/g, " ");
  if (!(node instanceof HTMLElement) || SKIPPED.has(node.tagName)) return "";
  const inner = () => [...node.childNodes].map(inline).join("");
  switch (node.tagName) {
    case "BR":
      return "\n";
    case "A":
      return link(inner().trim(), node.getAttribute("href") ?? "");
    case "B":
    case "STRONG":
      // Google Docs wraps a whole copy in <b style="font-weight:normal">.
      return /^(normal|400)$/.test(node.style.fontWeight) ? inner() : marked(inner(), "**");
    case "I":
    case "EM":
      return marked(inner(), "*");
    case "S":
    case "DEL":
    case "STRIKE":
      return marked(inner(), "~~");
    case "CODE":
      return marked(node.textContent, "`");
    case "IMG":
      return image(node.getAttribute("alt") ?? "", node.getAttribute("src") ?? "");
    default:
      return inner();
  }
}

function link(text: string, href: string): string {
  if (text.length === 0) return "";
  return /^(https?:|mailto:)/i.test(href) && text !== href ? `[${text}](${href})` : text;
}

/** An inline image keeps its address only when it has one the model can open. */
function image(alt: string, src: string): string {
  return /^https?:/i.test(src) ? `![${alt}](${src})` : alt;
}

/** Marks hug the words: "**bold** next", never "** bold**next". */
function marked(text: string, mark: string): string {
  const core = text.trim();
  if (core.length === 0) return text;
  const lead = text.slice(0, text.length - text.trimStart().length);
  return `${lead}${mark}${core}${mark}${text.slice(text.trimEnd().length)}`;
}

function tidy(text: string): string {
  return text
    .replace(/ *\n */g, "\n")
    .replace(/ {2,}/g, " ")
    .trim();
}

function oneLine(el: HTMLElement): string {
  return tidy([...el.childNodes].map(inline).join("")).replace(/\n+/g, " ");
}

function list(el: HTMLElement): string {
  const ordered = el.tagName === "OL";
  const lines: string[] = [];
  let number = Number(el.getAttribute("start") ?? "1") || 1;
  for (const item of el.children) {
    if (!(item instanceof HTMLElement)) continue;
    // A list placed straight inside a list (no <li>) belongs to the item before it.
    if (item.tagName === "UL" || item.tagName === "OL") {
      lines.push(...indented(list(item), "  "));
      continue;
    }
    const marker = ordered ? `${number}. ` : "- ";
    number += 1;
    const [first = "", ...rest] = itemParts(item).join("\n").split("\n");
    lines.push(
      `${marker}${first}`.trimEnd(),
      ...indented(rest.join("\n"), " ".repeat(marker.length))
    );
  }
  return lines.filter((line) => line.length > 0).join("\n");
}

/** An item's own text, then each list nested in it. */
function itemParts(item: HTMLElement): string[] {
  const parts: string[] = [];
  let run = "";
  const flush = () => {
    const text = tidy(run);
    if (text.length > 0) parts.push(text);
    run = "";
  };
  for (const child of item.childNodes) {
    if (!(child instanceof HTMLElement) || !BLOCKS.has(child.tagName)) {
      run += inline(child);
      continue;
    }
    flush();
    if (child.tagName === "UL" || child.tagName === "OL") {
      if (parts.length === 0) parts.push("");
      parts.push(list(child));
    } else parts.push(...block(child));
  }
  flush();
  return parts;
}

function indented(text: string, pad: string): string[] {
  return text.length === 0 ? [] : text.split("\n").map((line) => `${pad}${line}`);
}

function fence(el: HTMLElement): string {
  const code = el.textContent.replace(/\n$/, "");
  const language = /(?:^|\s)(?:language|lang)-([\w+-]+)/.exec(
    `${el.className} ${el.querySelector("code")?.className ?? ""}`
  );
  const marks = code.includes("```") ? "````" : "```";
  return `${marks}${language?.[1] ?? ""}\n${code}\n${marks}`;
}

function quoteBlock(text: string): string[] {
  if (text.length === 0) return [];
  return [
    text
      .split("\n")
      .map((line) => (line.length === 0 ? ">" : `> ${line}`))
      .join("\n")
  ];
}

function table(el: HTMLElement): string[] {
  const rows = [...el.querySelectorAll("tr")]
    .filter((row) => row.closest("table") === el)
    .map((row) =>
      [...row.children]
        .filter((cell) => cell instanceof HTMLElement)
        .map((cell) => oneLine(cell).replaceAll("|", "\\|"))
    )
    .filter((cells) => cells.length > 0);
  const [head, ...body] = rows;
  if (head === undefined) return [];
  const line = (cells: string[]) =>
    `| ${head.map((_, column) => cells[column] ?? "").join(" | ")} |`;
  return [[line(head), line(head.map(() => "---")), ...body.map(line)].join("\n")];
}
