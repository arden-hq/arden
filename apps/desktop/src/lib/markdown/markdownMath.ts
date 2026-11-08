import { unified } from "unified";
import remarkParse from "remark-parse";
import { visit } from "unist-util-visit";

const codeParser = unified().use(remarkParse).freeze();
const INLINE_MATH = /(?<!\\)\\\((.*?)(?<!\\)\\\)/g;
const DISPLAY_MATH = /(?<!\\)\\\[(.*?)(?<!\\)\\\]/g;
const DISPLAY_LINE = /^([ \t]*)\\\[(.*?)\\\][ \t]*$/;
const DISPLAY_DELIMITER_LINE = /^([ \t]*)\\([\[\]])[ \t]*$/;
const DOLLAR_DISPLAY_LINE = /^([ \t]*)\$\$([^$]+)\$\$[ \t]*$/;

export function normalizeLatexMathDelimiters(markdown: string): string {
  if (!markdown.includes("\\[") && !markdown.includes("\\(") && !markdown.includes("$$")) {
    return markdown;
  }

  const ranges: Array<{ start: number; end: number }> = [];
  visit(codeParser.parse(markdown), ["code", "inlineCode"], (node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) ranges.push({ start, end });
  });
  let output = "";
  let cursor = 0;
  for (const { start, end } of ranges) {
    output += normalizeLines(markdown.slice(cursor, start)) + markdown.slice(start, end);
    cursor = end;
  }
  return output + normalizeLines(markdown.slice(cursor));
}

function normalizeLines(source: string): string {
  return source
    .split("\n")
    .map((line) => {
      const delimiter = DISPLAY_DELIMITER_LINE.exec(line);
      if (delimiter) return `${delimiter[1]}$$`;
      const display = DISPLAY_LINE.exec(line) ?? DOLLAR_DISPLAY_LINE.exec(line);
      if (display) {
        const [, indentation = "", body = ""] = display;
        return `${indentation}$$\n${indentation}${body.trim()}\n${indentation}$$`;
      }
      return normalizeProse(line);
    })
    .join("\n");
}

function normalizeProse(prose: string): string {
  return prose
    .replace(DISPLAY_MATH, (_match, math: string) => `\n\n$$\n${math.trim()}\n$$\n\n`)
    .replace(INLINE_MATH, (_match, math: string) => `$$${math}$$`);
}
