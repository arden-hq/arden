export type Renderer = typeof import("@/components/ui/MarkdownRenderer");

export let renderer: Renderer | null = null;

export const markdownReady: Promise<Renderer> = import("@/components/ui/MarkdownRenderer").then(
  (module) => {
    renderer = module;
    return module;
  }
);
