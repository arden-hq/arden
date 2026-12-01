import { createContext } from "react";
import { visit } from "unist-util-visit";
import type { Link, Root, Text } from "mdast";
import {
  APP_DESTINATION_REF_KIND,
  parseAppDestinationHref,
  type AppDestinationRef
} from "@/lib/navigation/appDestination";

const WIKILINK_RE = /\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g;

const ALIASED_WIKILINK_RE = /\[\[([^[\]|\n]+)\|([^[\]\n]+)\]\]/g;
const INLINE_CODE_RE = /`+[^`\n]*`+/g;
const FENCE_RE = /^\s{0,3}(?:`{3,}|~{3,})/;

export function escapeWikiLinkPipes(markdown: string): string {
  if (!markdown.includes("[[")) return markdown;
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (FENCE_RE.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced || !line.includes("[[")) return line;
      return outsideInlineCode(line, (text) =>
        text.replace(
          ALIASED_WIKILINK_RE,
          (_, target: string, label: string) => `[[${target}\\|${label}]]`
        )
      );
    })
    .join("\n");
}

function outsideInlineCode(line: string, transform: (text: string) => string): string {
  let out = "";
  let last = 0;
  INLINE_CODE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_CODE_RE.exec(line))) {
    out += transform(line.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  return out + transform(line.slice(last));
}

export function remarkWikiLink(): (tree: Root) => void {
  return (tree: Root) => {
    visit(tree, "text", (node: Text, index, parent) => {
      if (!parent || index == null || !node.value.includes("[[")) return;
      const parts: Array<Text | WikiLinkNode> = [];
      let last = 0;
      WIKILINK_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = WIKILINK_RE.exec(node.value))) {
        if (m.index > last) parts.push({ type: "text", value: node.value.slice(last, m.index) });
        const [, rawTarget = "", rawLabel] = m;
        const target = rawTarget.trim();
        const label = (rawLabel ?? rawTarget).trim();
        parts.push({
          type: "link",
          url: "#wikilink",
          data: { hProperties: { className: "wikilink", "data-wikilink": target } },
          children: [{ type: "text", value: label }]
        });
        last = m.index + m[0].length;
      }
      if (parts.length === 0) return;
      if (last < node.value.length) parts.push({ type: "text", value: node.value.slice(last) });
      parent.children.splice(index, 1, ...parts);
      return index + parts.length;
    });
  };
}

const PROV_RE = /\((from [a-z0-9_.:-]+(?: \+ [a-z0-9_.:-]+)*|inferred(?: \+ [a-z0-9_.:-]+)*)\)/g;

export function remarkProvenance(): (tree: Root) => void {
  return (tree: Root) => {
    visit(tree, "text", (node: Text, index, parent) => {
      if (!parent || index == null || !node.value.includes("(")) return;
      const parts: Array<Text | WikiLinkNode> = [];
      let last = 0;
      PROV_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = PROV_RE.exec(node.value))) {
        const lead = node.value.slice(last, m.index).replace(/ $/, "");
        if (lead) parts.push({ type: "text", value: lead });
        const [, provenance = ""] = m;
        parts.push({
          type: "link",
          url: "#prov",
          data: { hProperties: { className: "prov", "data-prov": provenance } },
          children: [{ type: "text", value: provenance }]
        });
        last = m.index + m[0].length;
      }
      if (parts.length === 0) return;
      if (last < node.value.length) parts.push({ type: "text", value: node.value.slice(last) });
      parent.children.splice(index, 1, ...parts);
      return index + parts.length;
    });
  };
}

type WikiLinkNode = {
  type: "link";
  url: string;
  data: {
    hProperties: { className: string } & ({ "data-wikilink": string } | { "data-prov": string });
  };
  children: Text[];
};

const BARE_ARDEN_LINK_RE =
  /(?<![A-Za-z0-9_/:.-])arden:(?:(?:session|task|space|automation|memory|settings)\/[^\s<>)\]]+|(?:home|memory|automation|settings)\b)/g;
const LINK_TRAILING_PUNCT_RE = /[.,;:!?]+$/;

function ardenLinkLabel(destination: AppDestinationRef): string {
  switch (destination.kind) {
    case APP_DESTINATION_REF_KIND.session:
      return "Chat";
    case APP_DESTINATION_REF_KIND.task:
      return "Task";
    case APP_DESTINATION_REF_KIND.taskFile:
      return "Task file";
    case APP_DESTINATION_REF_KIND.space:
      return "Space";
    case APP_DESTINATION_REF_KIND.automation:
      return "Automation";
    case APP_DESTINATION_REF_KIND.home:
      return "Home";
    case APP_DESTINATION_REF_KIND.settings:
      return destination.tab ? `Settings (${destination.tab})` : "Settings";
    case APP_DESTINATION_REF_KIND.memory: {
      if (!destination.path) return "Memory";
      const leaf = destination.path.split("/").at(-1) ?? destination.path;
      const stem = leaf.replace(/\.md$/i, "").replace(/[-_]+/g, " ").trim();
      return stem.length > 0 ? stem : "Memory";
    }
  }
}

export function remarkArdenLink(): (tree: Root) => void {
  return (tree: Root) => {
    visit(tree, "text", (node: Text, index, parent) => {
      if (!parent || index == null || parent.type === "link" || !node.value.includes("arden:"))
        return;
      const parts: Array<Text | Link> = [];
      let last = 0;
      BARE_ARDEN_LINK_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = BARE_ARDEN_LINK_RE.exec(node.value))) {
        const raw = m[0];
        const trailing = LINK_TRAILING_PUNCT_RE.exec(raw)?.[0] ?? "";
        const href = trailing.length > 0 ? raw.slice(0, -trailing.length) : raw;
        const destination = parseAppDestinationHref(href);
        if (destination === null) continue;
        if (m.index > last) parts.push({ type: "text", value: node.value.slice(last, m.index) });
        parts.push({
          type: "link",
          url: href,
          children: [{ type: "text", value: ardenLinkLabel(destination) }]
        });
        last = m.index + href.length;
      }
      if (parts.length === 0) return;
      if (last < node.value.length) parts.push({ type: "text", value: node.value.slice(last) });
      parent.children.splice(index, 1, ...parts);
      return index + parts.length;
    });
  };
}

export type WikiLinkHandlers = {
  onNavigate: (target: string) => void;
  exists: (target: string) => boolean;
  existsInline?: (target: string) => boolean;
  onNavigateInline?: (target: string, anchor?: string | null) => void;
  resolve?: (target: string) => string | undefined;
};

export const WikiLinkContext = createContext<WikiLinkHandlers | undefined>(undefined);

export interface MemoryArtifactHref {
  path: string;
  anchor: string | null;
}

export function parseMemoryArtifactHref(href: string): MemoryArtifactHref | null {
  if (!href || href.startsWith("#") || href.startsWith("/") || /^[a-z][a-z\d+.-]*:/i.test(href)) {
    return null;
  }
  const [rawPath = "", rawAnchor] = href.split("#", 2);
  let path: string;
  let anchor: string | null;
  try {
    path = decodeURIComponent(rawPath).replace(/^\.\/+/, "");
    anchor = rawAnchor ? decodeURIComponent(rawAnchor) : null;
  } catch {
    return null;
  }
  if (!path.endsWith(".md")) return null;
  return { path, anchor };
}
