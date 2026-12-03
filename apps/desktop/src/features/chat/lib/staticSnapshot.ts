export const STATIC_SNAPSHOT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";

const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
const CSP_META_TAG = `<meta http-equiv="Content-Security-Policy" content="${STATIC_SNAPSHOT_CSP}">`;

export function buildStaticHtmlSnapshot(html: string): string {
  const withoutActiveTags = html
    .replace(/<(script|iframe|object)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, "")
    .replace(/<(script|iframe|object|embed)\b[^>]*\/?\s*>/giu, "");
  const withoutHandlers = withoutActiveTags
    .replace(/\s+on[a-z]+\s*=\s*"[^"]*"/giu, "")
    .replace(/\s+on[a-z]+\s*=\s*'[^']*'/giu, "")
    .replace(/\s+on[a-z]+\s*=\s*[^\s"'=<>`]+/giu, "");
  const withoutDangerousUrls = withoutHandlers
    .replace(/(\b(?:href|src|action)\s*=\s*")\s*(?:javascript|vbscript):[^"]*"/giu, '$1#"')
    .replace(/(\b(?:href|src|action)\s*=\s*')\s*(?:javascript|vbscript):[^']*'/giu, "$1#'");

  const hasCsp = /<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/iu.test(
    withoutDangerousUrls
  );
  let hardened: string;
  if (hasCsp) {
    hardened = withoutDangerousUrls.replace(
      /<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/giu,
      CSP_META_TAG
    );
  } else if (/<head\b[^>]*>/iu.test(withoutDangerousUrls)) {
    hardened = withoutDangerousUrls.replace(
      /<head\b[^>]*>/iu,
      (match) => `${match}${CSP_META_TAG}`
    );
  } else {
    hardened = `<!doctype html><html><head><meta charset="utf-8">${CSP_META_TAG}</head><body>${withoutDangerousUrls}</body></html>`;
  }

  if (new TextEncoder().encode(hardened).byteLength > MAX_SNAPSHOT_BYTES) {
    throw new Error("Static HTML snapshot exceeds the 16 MB limit");
  }
  return hardened;
}
