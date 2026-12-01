import { expect, test } from "bun:test";
import { unified } from "unified";
import remarkParse from "remark-parse";
import type { Link, Root, Text } from "mdast";
import { visit } from "unist-util-visit";
import { remarkArdenLink } from "@/lib/markdown/wikilink";

const linksIn = (markdown: string): Array<{ url: string; text: string }> => {
  const tree: Root = unified().use(remarkParse).parse(markdown);
  remarkArdenLink()(tree);
  const found: Array<{ url: string; text: string }> = [];
  visit(tree, "link", (node: Link) => {
    const text = node.children
      .filter((child): child is Text => child.type === "text")
      .map((child) => child.value)
      .join("");
    found.push({ url: node.url, text });
  });
  return found;
};

test("autolinks bare arden destinations outside code and preserves explicit labels", () => {
  const markdown = [
    "See arden:session/crisp-tiger~48ojbw, arden:task/job-inbox~a71j6g, and arden:memory/projects/arden-monorepo.md.",
    "Keep [Custom title](arden:session/crisp-tiger~48ojbw) and inline `arden:session/crisp-tiger~48ojbw`.",
    "Ignore arden:unknown/foo.",
    "```",
    "arden:session/crisp-tiger~48ojbw",
    "```"
  ].join("\n");

  expect(linksIn(markdown)).toEqual([
    { url: "arden:session/crisp-tiger~48ojbw", text: "Chat" },
    { url: "arden:task/job-inbox~a71j6g", text: "Task" },
    { url: "arden:memory/projects/arden-monorepo.md", text: "arden monorepo" },
    { url: "arden:session/crisp-tiger~48ojbw", text: "Custom title" }
  ]);
});
