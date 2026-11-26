import { HTML_TAG } from "@/lib/dom/htmlTags";
const MAX_HTML_LENGTH = 200_000;
const STRUCTURE = "a[href], ul, ol, h1, h2, h3, h4, h5, h6, pre, table, blockquote";
const SKIPPED: ReadonlySet<string> = new Set([
  HTML_TAG.script,
  HTML_TAG.style,
  HTML_TAG.meta,
  HTML_TAG.link,
  HTML_TAG.head,
  HTML_TAG.title,
  HTML_TAG.noscript,
  HTML_TAG.template
]);
const BLOCKS: ReadonlySet<string> = new Set([
  HTML_TAG.address,
  HTML_TAG.article,
  HTML_TAG.aside,
  HTML_TAG.blockquote,
  HTML_TAG.dd,
  HTML_TAG.details,
  HTML_TAG.div,
  HTML_TAG.dl,
  HTML_TAG.dt,
  HTML_TAG.figcaption,
  HTML_TAG.figure,
  HTML_TAG.footer,
  HTML_TAG.h1,
  HTML_TAG.h2,
  HTML_TAG.h3,
  HTML_TAG.h4,
  HTML_TAG.h5,
  HTML_TAG.h6,
  HTML_TAG.header,
  HTML_TAG.hr,
  HTML_TAG.li,
  HTML_TAG.main,
  HTML_TAG.nav,
  HTML_TAG.ol,
  HTML_TAG.p,
  HTML_TAG.pre,
  HTML_TAG.section,
  HTML_TAG.summary,
  HTML_TAG.table,
  HTML_TAG.ul
]);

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
    case HTML_TAG.ul:
    case HTML_TAG.ol: {
      const items = list(el);
      return items.length === 0 ? [] : [items];
    }
    case HTML_TAG.pre:
      return [fence(el)];
    case HTML_TAG.blockquote:
      return quoteBlock(blocksIn(el).join("\n\n"));
    case HTML_TAG.table:
      return table(el);
    case HTML_TAG.hr:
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
    case HTML_TAG.br:
      return "\n";
    case HTML_TAG.a:
      return link(inner().trim(), node.getAttribute("href") ?? "");
    case HTML_TAG.b:
    case HTML_TAG.strong:
      return /^(normal|400)$/.test(node.style.fontWeight) ? inner() : marked(inner(), "**");
    case HTML_TAG.i:
    case HTML_TAG.em:
      return marked(inner(), "*");
    case HTML_TAG.s:
    case HTML_TAG.del:
    case HTML_TAG.strike:
      return marked(inner(), "~~");
    case HTML_TAG.code:
      return marked(node.textContent, "`");
    case HTML_TAG.img:
      return image(node.getAttribute("alt") ?? "", node.getAttribute("src") ?? "");
    default:
      return inner();
  }
}

function link(text: string, href: string): string {
  if (text.length === 0) return "";
  return /^(https?:|mailto:)/i.test(href) && text !== href ? `[${text}](${href})` : text;
}

function image(alt: string, src: string): string {
  return /^https?:/i.test(src) ? `![${alt}](${src})` : alt;
}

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
  const ordered = el.tagName === HTML_TAG.ol;
  const lines: string[] = [];
  let number = Number(el.getAttribute("start") ?? "1") || 1;
  for (const item of el.children) {
    if (!(item instanceof HTMLElement)) continue;
    if (item.tagName === HTML_TAG.ul || item.tagName === HTML_TAG.ol) {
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
    if (child.tagName === HTML_TAG.ul || child.tagName === HTML_TAG.ol) {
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
