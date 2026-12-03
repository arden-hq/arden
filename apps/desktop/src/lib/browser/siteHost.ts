const BLANK_PAGE = "about:blank";

export const shownAddress = (url: string): string => (url === BLANK_PAGE ? "" : url);

export function siteHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || "Browser";
  } catch {
    return "Browser";
  }
}

const IPV4_HOST = /^\d{1,3}(\.\d{1,3}){3}$/;

export function splitHost(host: string): { readonly head: string; readonly tail: string } {
  const dot = host.indexOf(".");
  if (dot <= 0 || IPV4_HOST.test(host) || host.includes(":")) {
    return { head: host, tail: "" };
  }
  return { head: host.slice(0, dot), tail: host.slice(dot) };
}
