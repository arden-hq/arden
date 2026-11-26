import { codeDocument } from "@/lib/markdown/markdownFence";
import { MARKDOWN_VIEW, type MarkdownViewState } from "@/stores/peek-types";
import { fileName } from "@/lib/navigation/fileLocation";

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  bash: "bash",
  c: "c",
  cc: "cpp",
  cjs: "javascript",
  cpp: "cpp",
  css: "css",
  cts: "typescript",
  diff: "diff",
  go: "go",
  h: "c",
  hpp: "cpp",
  html: "html",
  ini: "ini",
  java: "java",
  js: "javascript",
  json: "json",
  jsonc: "json",
  jsx: "jsx",
  kt: "kotlin",
  kts: "kotlin",
  mjs: "javascript",
  mts: "typescript",
  patch: "diff",
  php: "php",
  py: "python",
  r: "r",
  rb: "ruby",
  rs: "rust",
  sh: "bash",
  sql: "sql",
  svg: "xml",
  swift: "swift",
  toml: "toml",
  ts: "typescript",
  tsx: "tsx",
  xml: "xml",
  yaml: "yaml",
  yml: "yaml",
  zsh: "bash"
};

const MARKDOWN_EXTENSIONS = new Set(["md", "mdown", "markdown"]);

const extension = (path: string): string => {
  const name = fileName(path);
  const separator = name.lastIndexOf(".");
  return separator < 0 ? "" : name.slice(separator + 1).toLowerCase();
};

export function localFileView(path: string, content: string): MarkdownViewState {
  const ext = extension(path);
  return {
    title: fileName(path),
    content: MARKDOWN_EXTENSIONS.has(ext)
      ? content
      : codeDocument(content, LANGUAGE_BY_EXTENSION[ext] ?? "text"),
    kind: MARKDOWN_VIEW.file,
    path
  };
}
