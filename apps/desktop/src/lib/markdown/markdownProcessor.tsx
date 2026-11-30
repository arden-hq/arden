import { cloneElement, isValidElement, type ReactNode } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import type { Components } from "react-markdown";
import type { Element, Root } from "hast";
import type { Root as MarkdownRoot } from "mdast";
import type { PluggableList } from "unified";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { urlAttributes } from "html-url-attributes";
import { visit } from "unist-util-visit";
import { VFile } from "vfile";
import { markdownUrlTransform } from "@/lib/navigation/appDestination";

const URL_ATTRIBUTE_ENTRIES = Object.entries(urlAttributes);

interface SourceBudgetCache<V> {
  get(key: string): V | undefined;
  set(key: string, value: V, size: number): void;
}

function createSourceBudgetCache<V>(budget: number): SourceBudgetCache<V> {
  const entries = new Map<string, { readonly value: V; readonly size: number }>();
  let charged = 0;
  const drop = (key: string): void => {
    const entry = entries.get(key);
    if (entry === undefined) return;
    entries.delete(key);
    charged -= entry.size;
  };
  return {
    get(key) {
      const entry = entries.get(key);
      if (entry === undefined) return undefined;
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key, value, size) {
      drop(key);
      if (size > budget) return;
      entries.set(key, { value, size });
      charged += size;
      for (const oldest of entries.keys()) {
        if (charged <= budget) break;
        drop(oldest);
      }
    }
  };
}

export interface MarkdownProcessorOptions {
  readonly components: Components;
  readonly remarkPlugins: PluggableList;
  readonly rehypePlugins: PluggableList;
}

interface ProcessedMarkdown {
  readonly syntax: MarkdownRoot;
  readonly tree: Root;
}

export interface MarkdownProcessor {
  parse(source: string): MarkdownRoot;
  process(
    source: string,
    options?: {
      readonly syntax?: MarkdownRoot | undefined;
      readonly cacheKey?: string | undefined;
    }
  ): ProcessedMarkdown;
  render(node: Root | Element): ReactNode;
  shell(node: Element, children: ReactNode): ReactNode;
}

const SHARED_TREE_SOURCE_BUDGET = 8 * 1024 * 1024;
const sharedTrees = new WeakMap<
  PluggableList,
  WeakMap<PluggableList, SourceBudgetCache<ProcessedMarkdown>>
>();

function sharedTreeCache(options: MarkdownProcessorOptions): SourceBudgetCache<ProcessedMarkdown> {
  let byRehype = sharedTrees.get(options.remarkPlugins);
  if (!byRehype) {
    byRehype = new WeakMap();
    sharedTrees.set(options.remarkPlugins, byRehype);
  }
  let cache = byRehype.get(options.rehypePlugins);
  if (!cache) {
    cache = createSourceBudgetCache(SHARED_TREE_SOURCE_BUDGET);
    byRehype.set(options.rehypePlugins, cache);
  }
  return cache;
}

const sharedProcessors = new WeakMap<
  Components,
  WeakMap<PluggableList, WeakMap<PluggableList, MarkdownProcessor>>
>();

export function markdownProcessorFor(options: MarkdownProcessorOptions): MarkdownProcessor {
  let byRemark = sharedProcessors.get(options.components);
  if (!byRemark) {
    byRemark = new WeakMap();
    sharedProcessors.set(options.components, byRemark);
  }
  let byRehype = byRemark.get(options.remarkPlugins);
  if (!byRehype) {
    byRehype = new WeakMap();
    byRemark.set(options.remarkPlugins, byRehype);
  }
  let processor = byRehype.get(options.rehypePlugins);
  if (!processor) {
    processor = createMarkdownProcessor(options);
    byRehype.set(options.rehypePlugins, processor);
  }
  return processor;
}

function createMarkdownProcessor(options: MarkdownProcessorOptions): MarkdownProcessor {
  const processor = unified()
    .use(remarkParse)
    .use(options.remarkPlugins)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(options.rehypePlugins)
    .freeze();
  const runtime = {
    Fragment,
    jsx,
    jsxs,
    components: options.components,
    ignoreInvalidStyle: true,
    passKeys: true
  };
  const render = (node: Root | Element): ReactNode => toJsxRuntime(node, runtime);
  return {
    parse(source: string) {
      return processor.parse(source);
    },
    process(source, { syntax: preparsed, cacheKey } = {}) {
      const cache = cacheKey === undefined ? undefined : sharedTreeCache(options);
      if (cache && cacheKey !== undefined) {
        const retained = cache.get(cacheKey);
        if (retained) return retained;
      }
      const syntax = preparsed ?? processor.parse(source);
      const tree = processor.runSync(syntax, new VFile(source));
      visit(tree, (node, index, parent) => {
        if (node.type === "raw" && parent && index !== undefined) {
          parent.children[index] = { type: "text", value: node.value };
        }
        if (node.type !== "element") return;
        for (const [key, tags] of URL_ATTRIBUTE_ENTRIES) {
          if (
            Object.hasOwn(node.properties, key) &&
            (tags === null || tags.includes(node.tagName))
          ) {
            node.properties[key] = markdownUrlTransform(String(node.properties[key] ?? ""));
          }
        }
      });
      const processed = { syntax, tree };
      if (cache) cache.set(cacheKey ?? source, processed, source.length);
      return processed;
    },
    render,
    shell(node: Element, children: ReactNode): ReactNode {
      const element = render({ ...node, children: [] });
      if (!isValidElement<Record<string, unknown>>(element))
        throw new Error("Markdown element did not produce JSX");
      return cloneElement(element, { key: `${node.tagName}-0` }, children);
    }
  };
}
