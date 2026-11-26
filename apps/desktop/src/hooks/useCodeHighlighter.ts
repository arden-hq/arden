import { useState } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import type { LanguageFn } from "highlight.js";
import type { PluggableList } from "unified";
import type { CodeHighlighter } from "@/components/ui/StreamingCode";

let highlightPlugin: PluggableList[number] | null = null;
let highlightCode: CodeHighlighter | null = null;
let highlightRequest: Promise<void> | null = null;

const GRAMMARS: ReadonlyArray<
  readonly [load: () => Promise<{ default: LanguageFn }>, names: readonly string[]]
> = [
  [() => import("highlight.js/lib/languages/bash"), ["bash", "sh", "shell", "zsh"]],
  [() => import("highlight.js/lib/languages/c"), ["c", "h"]],
  [() => import("highlight.js/lib/languages/cpp"), ["cpp", "cc", "hpp"]],
  [() => import("highlight.js/lib/languages/css"), ["css"]],
  [() => import("highlight.js/lib/languages/diff"), ["diff", "patch"]],
  [() => import("highlight.js/lib/languages/go"), ["go", "golang"]],
  [() => import("highlight.js/lib/languages/ini"), ["ini", "toml"]],
  [() => import("highlight.js/lib/languages/java"), ["java"]],
  [
    () => import("highlight.js/lib/languages/javascript"),
    ["javascript", "js", "jsx", "mjs", "cjs"]
  ],
  [() => import("highlight.js/lib/languages/json"), ["json", "jsonc"]],
  [() => import("highlight.js/lib/languages/kotlin"), ["kotlin", "kt"]],
  [() => import("highlight.js/lib/languages/markdown"), ["markdown", "md"]],
  [() => import("highlight.js/lib/languages/php"), ["php"]],
  [() => import("highlight.js/lib/languages/python"), ["python", "py"]],
  [() => import("highlight.js/lib/languages/r"), ["r"]],
  [() => import("highlight.js/lib/languages/ruby"), ["ruby", "rb"]],
  [() => import("highlight.js/lib/languages/rust"), ["rust", "rs"]],
  [() => import("highlight.js/lib/languages/sql"), ["sql"]],
  [() => import("highlight.js/lib/languages/swift"), ["swift"]],
  [
    () => import("highlight.js/lib/languages/typescript"),
    ["typescript", "ts", "tsx", "mts", "cts"]
  ],
  [() => import("highlight.js/lib/languages/xml"), ["xml", "html", "svg"]],
  [() => import("highlight.js/lib/languages/yaml"), ["yaml", "yml"]]
];

function loadHighlightPlugin(): Promise<void> {
  highlightRequest ??= Promise.all([
    import("rehype-highlight"),
    import("highlight.js/lib/core"),
    Promise.all(GRAMMARS.map(([load, names]) => load().then((m) => [m.default, names] as const)))
  ]).then(([rehypeHighlight, core, grammars]) => {
    const languages: Record<string, LanguageFn> = {};
    for (const [grammar, names] of grammars) for (const name of names) languages[name] = grammar;
    highlightPlugin = [rehypeHighlight.default, { languages, detect: false, ignoreMissing: true }];
    const hljs = core.default;
    for (const [name, language] of Object.entries(languages)) hljs.registerLanguage(name, language);
    highlightCode = (code, language) =>
      hljs.getLanguage(language)
        ? hljs.highlight(code, { language, ignoreIllegals: true }).value
        : null;
  });
  return highlightRequest;
}

function useHighlightAssets(enabled: boolean): boolean {
  const [, setLoaded] = useState(false);
  useAsyncWork(
    (signal) => {
      if (!enabled || highlightPlugin !== null) return;
      return loadHighlightPlugin().then(() => {
        if (!signal.aborted) setLoaded(true);
      });
    },
    [enabled]
  );
  return enabled && highlightPlugin !== null;
}

export function useHighlightPlugin(enabled: boolean): PluggableList[number] | null {
  return useHighlightAssets(enabled) ? highlightPlugin : null;
}

export function useCodeHighlighter(): CodeHighlighter | null {
  return useHighlightAssets(true) ? highlightCode : null;
}
