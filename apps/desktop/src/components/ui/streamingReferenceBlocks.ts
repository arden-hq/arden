import type { Definition, Root } from "mdast";
import { visit } from "unist-util-visit";
import { healStreamingTail } from "@/components/ui/streamingMarkdownTail";
import type { MarkdownProcessor } from "@/lib/markdown/markdownProcessor";
import { ROOT_CONTENT_TYPE, ROOT_TYPE } from "@/lib/protocolValues/misc";

export interface ReferenceBlock {
  readonly content: string;
  readonly syntax: Root;
  readonly cacheKey: string;
}

export function createReferenceBlocks({
  processor
}: {
  readonly processor: MarkdownProcessor;
}): (input: {
  readonly source: string;
  readonly initialSyntax?: Root | undefined;
  readonly healTail?: boolean | undefined;
}) => ReferenceBlock[] | undefined {
  let previous = "";
  let context = "";
  let signature = "";
  let offset = 0;
  let completed: ReferenceBlock[] = [];

  return function split({ source, initialSyntax, healTail = false }) {
    const incremental = context !== "" && source.startsWith(previous);
    const probe = incremental ? context + source.slice(offset) : source;
    const syntax = initialSyntax ?? processor.parse(probe);
    const allDefinitions = syntax.children.filter(
      (node): node is Definition => node.type === ROOT_CONTENT_TYPE.definition
    );
    let definitionCount = 0;
    let hasFootnotes = false;
    visit(syntax, (node) => {
      if (node.type === ROOT_TYPE.definition) definitionCount++;
      if (node.type === ROOT_TYPE.footnoteDefinition || node.type === ROOT_TYPE.footnoteReference)
        hasFootnotes = true;
    });
    if (hasFootnotes || allDefinitions.length === 0 || definitionCount !== allDefinitions.length) {
      context = "";
      previous = "";
      completed = [];
      offset = 0;
      return undefined;
    }
    const seen = new Set<string>();
    const definitions = allDefinitions.filter((node) => {
      if (seen.has(node.identifier)) return false;
      seen.add(node.identifier);
      return true;
    });
    const definitionSource = `${definitions
      .map((node) => {
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start === undefined || end === undefined)
          throw new Error("Parsed definition has no source range");
        return probe.slice(start, end);
      })
      .join("\n\n")}\n\n`;
    const nextSignature = JSON.stringify(
      definitions.map(({ identifier, url, title }) => ({ identifier, url, title }))
    );
    if (incremental && signature !== nextSignature) {
      context = "";
      return split({ source, healTail });
    }
    const nodes = syntax.children.filter((node) => node.type !== ROOT_CONTENT_TYPE.definition);
    const last = nodes.at(-1);
    const tailStart = last?.position?.start.offset;
    if (last === undefined || tailStart === undefined) {
      context = "";
      return undefined;
    }
    const blocks = nodes.map((node) => {
      const start = node.position?.start.offset ?? 0;
      const end = node.position?.end.offset ?? start;
      return {
        content: probe,
        syntax: { type: "root" as const, children: [...definitions, node] },
        cacheKey: `${nextSignature}\u0000${start}:${end}\u0000${probe.slice(start, end)}`
      };
    });
    if (healTail && !/\n[ \t]*\n[ \t]*$/.test(probe)) {
      let healFrom: number | undefined;
      const contentEnd = probe.trimEnd().length;
      visit(last, ["paragraph", "heading"], (node) => {
        if ((node.position?.end.offset ?? -1) >= contentEnd) healFrom = node.position?.start.offset;
      });
      if (healFrom !== undefined) {
        const healed = probe.slice(0, healFrom) + healStreamingTail(probe.slice(healFrom));
        if (healed !== probe) {
          const tail = definitionSource + healed.slice(tailStart);
          blocks[blocks.length - 1] = {
            content: tail,
            syntax: processor.parse(tail),
            cacheKey: `${nextSignature}\u0000${tail}`
          };
        }
      }
    }
    if (!incremental) completed = [];
    completed = [...completed, ...blocks.slice(0, -1)];
    offset = incremental ? offset + tailStart - context.length : tailStart;
    context = definitionSource;
    signature = nextSignature;
    previous = source;
    return [...completed, ...blocks.slice(-1)];
  };
}
