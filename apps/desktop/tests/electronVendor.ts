// The main process reads std from a bundle the Electron build writes (electron/vendor/std.cjs).
// Tests that load a main-process module call this first, so the same names come from the source.
import { plugin } from "bun";

const STD_ENTRIES = ["atomic-file", "sleep", "url", "vault-card", "vault-contact", "vault-key"];

export function useVendorSource(): void {
  plugin({
    name: "electron-vendor-std",
    setup(build) {
      build.onResolve({ filter: /\/vendor\/std\.cjs$/ }, () => ({
        path: "std",
        namespace: "electron-vendor"
      }));
      build.onLoad({ filter: /.*/, namespace: "electron-vendor" }, () => ({
        loader: "ts",
        contents: STD_ENTRIES.map(
          (entry) => `export * from ${JSON.stringify(Bun.resolveSync(`@arden-hq/std/${entry}`, import.meta.dir))};`
        ).join("\n")
      }));
    }
  });
}
