export interface FilePlace {
  readonly name: string;
  readonly where: string;
}

const ARDEN_DATA = /(^|\/)\.arden(\/|$)|\/conversations\/[^/]+\/artifacts\//;
const HOME = /^\/(?:Users|home)\/[^/]+(?=\/|$)/;
const TEMPORARY = /^\/(?:private\/)?(?:tmp|var\/folders)(\/|$)/;
const CONTAINERS: ReadonlySet<string> = new Set([
  "src",
  "code",
  "dev",
  "Developer",
  "projects",
  "Projects",
  "repos",
  "git"
]);

export function fileName(path: string): string {
  return path.split(/[\\/]/).findLast((part) => part.length > 0) ?? path;
}

export function splitFilePath(path: string): { readonly directory: string; readonly name: string } {
  const name = fileName(path);
  const trimmed = path.replace(/[\\/]+$/, "");
  return { directory: trimmed.slice(0, Math.max(0, trimmed.length - name.length)), name };
}

export function filePlace(path: string): FilePlace {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0);
  return { name: fileName(path), where: folderWords(path, parts.slice(0, -1)) };
}

function folderWords(path: string, folders: readonly string[]): string {
  if (ARDEN_DATA.test(path)) return "Arden’s files";
  if (TEMPORARY.test(path)) return "a temporary folder";
  const home = HOME.exec(path);
  const homeDepth = home ? home[0].split("/").filter(Boolean).length : 0;
  let shown = folders.slice(homeDepth);
  if (shown.length === 0) return home ? "your home folder" : "the top of the disk";
  if (shown.length > 1 && CONTAINERS.has(shown[0] ?? "")) shown = shown.slice(1);
  if (shown.length <= 2) return shown.join(" › ");
  return `${shown[0]} › … › ${shown.at(-1)}`;
}
