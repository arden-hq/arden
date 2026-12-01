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
    const text: string[] = [];
    visit(node, "text", (child: Text) => {
      text.push(child.value);
    });
    found.push({ url: node.url, text: text.join("") });
  });
  return found;
};

test("autolinks bare arden destinations outside code, handles work and parens, and avoids nested anchors", () => {
  const markdown = [
    "See arden:session/crisp-tiger~48ojbw, arden:task/job-inbox~a71j6g, (arden:memory/notes/foo_(bar).md.), and arden:work.",
    "Keep [Custom title](arden:session/crisp-tiger~48ojbw), [**arden:session/crisp-tiger~48ojbw**](arden:session/crisp-tiger~48ojbw), and inline `arden:session/crisp-tiger~48ojbw`.",
    "Ignore arden:unknown/foo and arden:session/%ZZ.",
    "```",
    "arden:session/crisp-tiger~48ojbw",
    "```"
  ].join("\n");

  expect(linksIn(markdown)).toEqual([
    { url: "arden:session/crisp-tiger~48ojbw", text: "Chat" },
    { url: "arden:task/job-inbox~a71j6g", text: "Task" },
    { url: "arden:memory/notes/foo_(bar).md", text: "foo (bar)" },
    { url: "arden:work", text: "Home" },
    { url: "arden:session/crisp-tiger~48ojbw", text: "Custom title" },
    { url: "arden:session/crisp-tiger~48ojbw", text: "arden:session/crisp-tiger~48ojbw" }
  ]);
});
