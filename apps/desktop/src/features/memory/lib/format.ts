const _CITE_RE = /\s*\(record:[0-9a-fA-F]{6,}(?:,\s*record:[0-9a-fA-F]{6,})*\)/g;
export function stripCites(s: string): string {
  return s.replace(_CITE_RE, "");
}
