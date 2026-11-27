import path from "node:path";

const DIST_DIR = "dist";

export function resolveDesktopRoot(moduleDir: string): string {
  const parent = path.dirname(moduleDir);
  return path.basename(parent) === DIST_DIR ? path.dirname(parent) : parent;
}
