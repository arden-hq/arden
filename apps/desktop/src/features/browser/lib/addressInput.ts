export function addressTarget(input: string): string | undefined {
  const text = input.trim();
  if (text === "") return undefined;
  if (/\s/.test(text)) return searchUrl(text);
  if (KNOWN_SCHEME.test(text)) return text;
  const host = hostOf(text);
  if (host === undefined) return searchUrl(text);
  return LOCAL_HOST.test(host) || isIpv4(host) || host.startsWith("[")
    ? `http://${text}`
    : `https://${text}`;
}

const KNOWN_SCHEME = /^(https?|file|about):/i;
const LOCAL_HOST = /^(localhost|[^.]+(\.[^.]+)*\.localhost)$/i;
const DOMAIN_LABEL = /^(?!-)[\p{L}\p{N}-]{1,63}(?<!-)$/u;
const TOP_LEVEL = /^(\p{L}{2,63}|xn--[a-z0-9-]{1,59})$/iu;

function hostOf(text: string): string | undefined {
  const authority = text.split(/[/?#]/, 1)[0] ?? "";
  const match = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/i.exec(authority);
  const host = match?.[1];
  if (host === undefined) return undefined;
  if (host.startsWith("[") || LOCAL_HOST.test(host) || isIpv4(host)) return host;
  const labels = host.replace(/\.$/, "").split(".");
  const topLevel = labels.at(-1) ?? "";
  if (labels.length < 2 || !TOP_LEVEL.test(topLevel)) return undefined;
  return labels.every((label) => DOMAIN_LABEL.test(label)) ? host : undefined;
}

function isIpv4(host: string): boolean {
  const parts = host.split(".");
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

function searchUrl(query: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}
