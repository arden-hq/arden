const BLANK_PAGE = "about:blank";

export const shownAddress = (url: string): string => (url === BLANK_PAGE ? "" : url);

export function siteHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || "Browser";
  } catch {
    return "Browser";
  }
}
