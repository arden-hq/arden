// Architecture rules for the desktop app. `bun run depcruise` fails on a
// violation that .dependency-cruiser-known-violations.json does not list.
// Layer rules count type-only imports too (direction, not load order);
// only the cycle rule is limited to runtime edges.

const desktop = "^apps/desktop/src/"

/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "window-not-to-main-process",
      severity: "error",
      comment:
        "Window code (src/) imports only from src/ and packages, never from main-process code (electron/) or another file beside src/, which could relay it. Only the IPC contract files cross: put a shared type or payload there, and reach the main process through the bridge.",
      from: { path: `${desktop}` },
      to: {
        pathNot: "^(apps/desktop/src/|apps/desktop/css-layers\\.mjs$|apps/desktop/electron/(ipc-contract-types|ipc-payloads)\\.(cjs|d\\.cts)$|\\.engine/|\\.\\./)|node_modules/",
        dependencyTypesNot: ["core"],
        couldNotResolve: false
      }
    },
    {
      name: "no-rich-text-editor",
      severity: "error",
      comment: "The composer stays plain text (owner decision 2026-11-12): no rich-text editor package. Text fields go through components/ui/RichTextField.",
      from: { path: "^apps/desktop/" },
      to: {
        path: "(^|node_modules/)(@tiptap|prosemirror-[^/]+|lexical|@lexical|slate|slate-react|slate-history|quill|react-quill|draft-js|@milkdown|@remirror|@blocknote|@ckeditor|ckeditor5|tinymce|@tinymce|@editorjs|@udecode|platejs|@platejs)(/|$)"
      }
    },
    {
      name: "main-process-not-to-window",
      severity: "error",
      comment: "Main-process code (electron/) never imports window code (src/). Move what both need into the IPC contract files.",
      from: { path: "^apps/desktop/electron/" },
      to: { path: `${desktop}` }
    },
    {
      name: "no-circular-runtime",
      severity: "error",
      comment: "No runtime import cycle; type-only cycles are allowed.",
      from: {},
      to: { circular: true, viaOnly: { dependencyTypesNot: ["type-only"] } }
    },
    {
      name: "desktop-api-layer",
      severity: "error",
      comment: "Desktop layer order: api may import lib only (SPACE-CHAT).",
      from: { path: `${desktop}api/` },
      to: { path: `${desktop}(stores|session-sync|actions|hooks|components|domain)/` }
    },
    {
      name: "desktop-stores-layer",
      severity: "error",
      comment: "Desktop layer order: stores may import api, domain and lib only (SPACE-CHAT, TOOLING-15).",
      from: { path: `${desktop}stores/` },
      to: { path: `${desktop}(session-sync|actions|hooks|components)/` }
    },
    {
      name: "desktop-session-sync-layer",
      severity: "error",
      comment: "Desktop layer order: session-sync may import stores, api, domain and lib only (SPACE-CHAT).",
      from: { path: `${desktop}session-sync/` },
      to: { path: `${desktop}(actions|hooks|components)/` }
    },
    {
      name: "desktop-lib-not-to-actions",
      severity: "error",
      comment: "Desktop lib and domain never call actions or hooks: they sit under both (SPACE-CHAT, SPACE-UI-22).",
      from: { path: `${desktop}(lib|domain)/` },
      to: { path: `${desktop}(actions|hooks)/` }
    },
    {
      name: "desktop-actions-not-to-ui",
      severity: "error",
      comment: "Desktop actions never depend on UI components, types included; menus share lib/menu/model (SPACE-UI-11).",
      from: { path: `${desktop}actions/` },
      to: { path: `${desktop}components/ui/` }
    },
    {
      name: "desktop-shared-not-to-features",
      severity: "error",
      comment:
        "Unidirectional: shared code (every top-level src/ dir but features/, app/ and dev/) never imports features/ or app/ (shared -> features -> app).",
      from: { path: `${desktop}(?!(features|app|dev)/)[^/]+/` },
      to: { path: `${desktop}(features|app)/` }
    },
    {
      name: "desktop-features-not-to-app",
      severity: "error",
      comment: "Features never import app/: the app layer composes them (shared -> features -> app).",
      from: { path: `${desktop}features/` },
      to: { path: `${desktop}app/` }
    },
    {
      name: "desktop-app-features-via-index",
      severity: "error",
      comment:
        "app/ reaches a feature only through its public entry, features/<name>/index.ts (a lazy import() of a page chunk stays deep so it stays split).",
      from: { path: `${desktop}app/` },
      to: {
        path: `${desktop}features/[^/]+/`,
        pathNot: `${desktop}features/[^/]+/index\\.ts$`,
        dependencyTypesNot: ["dynamic-import"]
      }
    },
    {
      name: "desktop-no-cross-feature",
      severity: "error",
      comment:
        "A feature never imports another feature: lift shared UI to src/components/ui (props-only) or src/components/domain (store-aware), or shared logic to src/lib | src/actions | src/api | src/stores.",
      from: { path: `${desktop}features/([^/]+)/` },
      to: { path: `${desktop}features/`, pathNot: `${desktop}features/$1/` }
    }
  ],
  options: {
    doNotFollow: { path: "(^|/)node_modules/" },
    exclude: { path: ["^apps/desktop/(dist|release|third_party)/"] },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: `${__dirname}/tooling/depcruise.tsconfig.json` },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["arden-source", "import", "require", "types", "default"],
      extensions: [".ts", ".tsx", ".d.ts", ".js", ".cjs", ".mjs"]
    }
  }
}
