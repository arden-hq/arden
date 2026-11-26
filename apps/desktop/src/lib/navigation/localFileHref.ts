import { URL_PROTOCOL } from "@/lib/dom/urlProtocol";

const FILE_SCHEME = /^file:/i;
const WINDOWS_DRIVE_PATH = /^\/[a-z]:\//i;
const LOCAL_HOST = "localhost";

export function parseLocalFileHref(href: string | undefined): string | null {
  if (!href) return null;

  if (href.startsWith("/")) {
    try {
      const [path = ""] = href.split("#", 1);
      return decodeURIComponent(path);
    } catch {
      return null;
    }
  }

  if (!FILE_SCHEME.test(href)) return null;

  try {
    const url = new URL(href);
    if (url.protocol !== URL_PROTOCOL.file || (url.hostname && url.hostname !== LOCAL_HOST))
      return null;
    const decodedPath = decodeURIComponent(url.pathname);
    return WINDOWS_DRIVE_PATH.test(decodedPath) ? decodedPath.slice(1) : decodedPath;
  } catch {
    return null;
  }
}
