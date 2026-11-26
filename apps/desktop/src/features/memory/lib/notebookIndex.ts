import { MEMORY_FOLDER } from "@/features/memory/lib/memoryPaths";
const RESERVED_DIRECTORIES = new Set(["raw", ".arden", ".index", ".maintenance"]);
const RESERVED_ROOT_FILES = new Set(["tooling.md"]);

function pathParts(path: string): string[] {
  return path.split("/").filter(Boolean);
}

export function isNotebookResourcePath(path: string): boolean {
  const parts = pathParts(path);
  if (parts.some((part) => RESERVED_DIRECTORIES.has(part))) return false;
  if (parts[0] === MEMORY_FOLDER.changelog) return false;
  const [only] = parts;
  if (parts.length === 1 && only !== undefined && RESERVED_ROOT_FILES.has(only)) return false;
  return parts.length > 0;
}
