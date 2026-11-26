import { stripCitationMarkers } from "@arden-hq/protocol/chat";
import { markdownUrlTransform } from "@/lib/navigation/appDestination";

export const INLINE_NODE_KIND = {
  code: "code",
  em: "em",
  link: "link",
  strong: "strong",
  text: "text"
} as const;

type Kind = typeof INLINE_NODE_KIND;

export type InlineNode =
  | { readonly kind: Kind["text"]; readonly text: string }
  | { readonly kind: Kind["code"]; readonly text: string }
  | { readonly kind: Kind["strong"]; readonly children: readonly InlineNode[] }
  | { readonly kind: Kind["em"]; readonly children: readonly InlineNode[] }
  | {
      readonly kind: Kind["link"];
      readonly href: string;
      readonly children: readonly InlineNode[];
    };

const INLINE_MARKUP_CHAR = {
  backslash: "\\",
  backtick: "`",
  openBracket: "[",
  closeBracket: "]",
  openParen: "(",
  closeParen: ")",
  lessThan: "<",
  star: "*",
  underscore: "_",
  tilde: "~",
  h: "h",
  upperH: "H"
} as const;
type InlineMarkupChar = (typeof INLINE_MARKUP_CHAR)[keyof typeof INLINE_MARKUP_CHAR];
const ESCAPABLE = /[\\`*_{}[\]()#+\-.!|~<>:"']/;
const BARE_URL = /^https?:\/\/[^\s<>]+/;
const URL_TRAIL = /[.,;:!?'"]+$/;

const READ_AS_MARKUP = new Set(["\\", "`", "*", "_", "[", "]", "<", ">", "~", ":"]);

export function escapeInline(text: string): string {
  return Array.from(text, (char) => (READ_AS_MARKUP.has(char) ? `\\${char}` : char)).join("");
}

export function parseInline(source: string): readonly InlineNode[] {
  return merge(parseRun(stripCitationMarkers(source), true));
}

function inlinePlainText(nodes: readonly InlineNode[]): string {
  return nodes
    .map((node) =>
      node.kind === INLINE_NODE_KIND.text || node.kind === INLINE_NODE_KIND.code
        ? node.text
        : inlinePlainText(node.children)
    )
    .join("");
}

export function inlineLabel(source: string): string {
  return inlinePlainText(parseInline(source));
}

export function truncateInline(nodes: readonly InlineNode[], max: number): readonly InlineNode[] {
  if (inlinePlainText(nodes).length <= max) return nodes;
  const cut = take(nodes, max - 1);
  return merge([...trimTrailingSpace(cut), { kind: "text", text: "…" }]);
}

function take(nodes: readonly InlineNode[], budget: number): InlineNode[] {
  const out: InlineNode[] = [];
  let left = budget;
  for (const node of nodes) {
    if (left <= 0) break;
    if (node.kind === INLINE_NODE_KIND.text || node.kind === INLINE_NODE_KIND.code) {
      const text = node.text.slice(0, left);
      left -= text.length;
      out.push({ ...node, text });
      continue;
    }
    const children = take(node.children, left);
    left -= inlinePlainText(children).length;
    out.push({ ...node, children });
  }
  return out;
}

function trimTrailingSpace(nodes: InlineNode[]): InlineNode[] {
  const last = nodes.at(-1);
  if (last?.kind !== INLINE_NODE_KIND.text) return nodes;
  const text = last.text.trimEnd();
  return text.length === 0 ? nodes.slice(0, -1) : [...nodes.slice(0, -1), { kind: "text", text }];
}

function parseRun(source: string, links: boolean): InlineNode[] {
  const out: InlineNode[] = [];
  let text = "";
  const flush = () => {
    if (text.length > 0) out.push({ kind: "text", text });
    text = "";
  };
  let index = 0;
  while (index < source.length) {
    const char = source[index] ?? "";
    const rest = source.slice(index);

    if (char === INLINE_MARKUP_CHAR.backslash && ESCAPABLE.test(source[index + 1] ?? "")) {
      text += source[index + 1];
      index += 2;
      continue;
    }

    if (char === INLINE_MARKUP_CHAR.backtick) {
      const fence = /^`+/.exec(rest)?.[0] ?? INLINE_MARKUP_CHAR.backtick;
      const close = source.indexOf(fence, index + fence.length);
      if (
        close > index + fence.length - 1 &&
        source[close + fence.length] !== INLINE_MARKUP_CHAR.backtick
      ) {
        const body = source.slice(index + fence.length, close);
        if (body.trim().length > 0) {
          flush();
          out.push({ kind: "code", text: stripCodePadding(body) });
          index = close + fence.length;
          continue;
        }
      }
      text += fence;
      index += fence.length;
      continue;
    }

    if (links && char === INLINE_MARKUP_CHAR.openBracket) {
      const link = readLink(source, index);
      if (link !== null) {
        flush();
        const children = parseRun(link.label, false);
        const href = safeHref(link.href);
        if (href === null) out.push(...children);
        else out.push({ kind: "link", href, children });
        index = link.end;
        continue;
      }
    }

    if (links && char === INLINE_MARKUP_CHAR.lessThan) {
      const auto = /^<((?:https?|mailto|arden):[^\s<>]+)>/.exec(rest);
      const href = auto?.[1] === undefined ? null : safeHref(auto[1]);
      if (auto !== null && href !== null) {
        flush();
        out.push({ kind: "link", href, children: [{ kind: "text", text: auto[1] ?? "" }] });
        index += auto[0].length;
        continue;
      }
    }

    if (
      links &&
      (char === INLINE_MARKUP_CHAR.h || char === INLINE_MARKUP_CHAR.upperH) &&
      wordStart(source, index)
    ) {
      const bare = BARE_URL.exec(rest)?.[0].replace(URL_TRAIL, "");
      const href = bare === undefined ? null : safeHref(balanceParens(bare));
      if (href !== null) {
        flush();
        out.push({ kind: "link", href, children: [{ kind: "text", text: href }] });
        index += href.length;
        continue;
      }
    }

    if (
      char === INLINE_MARKUP_CHAR.star ||
      char === INLINE_MARKUP_CHAR.underscore ||
      char === INLINE_MARKUP_CHAR.tilde
    ) {
      const span = readEmphasis(source, index);
      if (span !== null) {
        flush();
        const children = parseRun(span.inner, links);
        if (span.kind === EMPHASIS_KIND.del) out.push(...children);
        else out.push({ kind: span.kind, children });
        index = span.end;
        continue;
      }
      const run = /^([*_~])\1*/.exec(rest)?.[0] ?? char;
      text += run;
      index += run.length;
      continue;
    }

    text += char;
    index += 1;
  }
  flush();
  return out;
}

function readLink(
  source: string,
  start: number
): { readonly label: string; readonly href: string; readonly end: number } | null {
  const labelEnd = balanced(
    source,
    start,
    INLINE_MARKUP_CHAR.openBracket,
    INLINE_MARKUP_CHAR.closeBracket
  );
  if (labelEnd === null || source[labelEnd + 1] !== INLINE_MARKUP_CHAR.openParen) return null;
  const hrefEnd = balanced(
    source,
    labelEnd + 1,
    INLINE_MARKUP_CHAR.openParen,
    INLINE_MARKUP_CHAR.closeParen
  );
  if (hrefEnd === null) return null;
  const label = source.slice(start + 1, labelEnd);
  if (label.trim().length === 0) return null;
  const target = source.slice(labelEnd + 2, hrefEnd).trim();
  const angled = /^<([^<>]*)>/.exec(target);
  const href = angled?.[1] ?? target.split(/\s+/)[0] ?? "";
  return { label, href, end: hrefEnd + 1 };
}

function balanced(
  source: string,
  start: number,
  open: InlineMarkupChar,
  close: InlineMarkupChar
): number | null {
  let depth = 0;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (char === INLINE_MARKUP_CHAR.backslash) {
      index += 1;
      continue;
    }
    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return null;
}

const EMPHASIS_KIND = { strong: "strong", em: "em", del: "del" } as const;
type EmphasisKind = (typeof EMPHASIS_KIND)[keyof typeof EMPHASIS_KIND];

function readEmphasis(
  source: string,
  start: number
): { readonly kind: EmphasisKind; readonly inner: string; readonly end: number } | null {
  const char = source[start] ?? "";
  const run = /^([*_~])\1*/.exec(source.slice(start))?.[0] ?? "";
  const width = char === INLINE_MARKUP_CHAR.tilde ? 2 : Math.min(run.length, 2);
  if (char === INLINE_MARKUP_CHAR.tilde && run.length < 2) return null;
  const marker = char.repeat(width);
  const after = source[start + width] ?? "";
  if (after === "" || /\s/.test(after)) return null;
  if (char === INLINE_MARKUP_CHAR.underscore && /[A-Za-z0-9]/.test(source[start - 1] ?? ""))
    return null;
  let search = start + width + 1;
  while (search <= source.length) {
    const close = source.indexOf(marker, search);
    if (close === -1) return null;
    const before = source[close - 1] ?? "";
    const next = source[close + width] ?? "";
    const closes =
      !/\s/.test(before) &&
      before !== INLINE_MARKUP_CHAR.backslash &&
      next !== char &&
      !(char === INLINE_MARKUP_CHAR.underscore && /[A-Za-z0-9]/.test(next));
    if (closes) {
      return {
        kind: emphasisKind(char, width),
        inner: source.slice(start + width, close),
        end: close + width
      };
    }
    search = close + 1;
  }
  return null;
}

function emphasisKind(char: string, width: number): EmphasisKind {
  if (char === INLINE_MARKUP_CHAR.tilde) return EMPHASIS_KIND.del;
  return width === 2 ? EMPHASIS_KIND.strong : EMPHASIS_KIND.em;
}

function wordStart(source: string, index: number): boolean {
  return index === 0 || /[\s(]/.test(source[index - 1] ?? "");
}

function balanceParens(url: string): string {
  let result = url;
  while (result.endsWith(")")) {
    const opens = result.split("(").length - 1;
    const closes = result.split(")").length - 1;
    if (closes <= opens) break;
    result = result.slice(0, -1);
  }
  return result;
}

function stripCodePadding(body: string): string {
  return body.length > 2 && body.startsWith(" ") && body.endsWith(" ") ? body.slice(1, -1) : body;
}

function safeHref(href: string): string | null {
  if (href.length === 0) return null;
  const safe = markdownUrlTransform(href);
  return safe.length === 0 ? null : safe;
}

function merge(nodes: readonly InlineNode[]): InlineNode[] {
  const out: InlineNode[] = [];
  for (const node of nodes) {
    const last = out.at(-1);
    if (node.kind === INLINE_NODE_KIND.text && last?.kind === INLINE_NODE_KIND.text) {
      out[out.length - 1] = { kind: "text", text: last.text + node.text };
    } else if (node.kind === INLINE_NODE_KIND.text && node.text.length === 0) {
      continue;
    } else {
      out.push(node);
    }
  }
  return out;
}
