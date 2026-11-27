import path from "node:path";
import { resolveDesktopRoot } from "./desktop-root.ts";

function nativeDirectory({ packaged }: { packaged: boolean }): string {
  return packaged
    ? path.join(process.resourcesPath, "native")
    : path.join(resolveDesktopRoot(__dirname), ".cache/native");
}

export function nativeHelper(name: string, options: { packaged: boolean }): string {
  return path.join(nativeDirectory(options), name);
}
