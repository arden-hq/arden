import { mock } from "bun:test";
import { createElement } from "react";
import { renderToReadableStream } from "react-dom/server";

void mock.module("@/components/ui/MarkdownRenderer", () => {
  throw new TypeError("Markdown module failed to load");
});

const { Markdown, ProseLink, SourceReferences } = await import("@/components/ui/Markdown");
const errors: unknown[] = [];
const stream = await renderToReadableStream(
  [
    createElement(Markdown, {
      key: "first",
      content: "First\n<bubble/>\nSecond\uE200cite\uE202turn1search1\uE201"
    }),
    createElement(Markdown, { key: "next", content: "Still here", streaming: true }),
    createElement(ProseLink, { key: "link", href: "https://example.com/" }, "Link label"),
    createElement(SourceReferences, { key: "sources", references: ["https://example.com/"] })
  ],
  { onError: (error) => void errors.push(error) }
);
await stream.allReady;
if (errors.length > 0) throw errors[0];
process.stdout.write(await new Response(stream).text());
