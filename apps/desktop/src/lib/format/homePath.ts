export function homeRelative(path: string): string {
  return path.replace(/^\/Users\/[^/]+/, "~");
}
