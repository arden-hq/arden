interface MemoryPathIdentity {
  readonly path: string;
  readonly aliases: readonly string[];
}

export function resolveMemoryPath<T extends MemoryPathIdentity>(
  pages: readonly T[],
  path: string
): T | undefined {
  const exact = pages.find((page) => page.path === path);
  if (exact) return exact;
  const matches = pages.filter((page) => page.aliases.includes(path));
  return matches.length === 1 ? matches[0] : undefined;
}
