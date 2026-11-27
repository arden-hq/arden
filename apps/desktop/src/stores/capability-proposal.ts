import type { CapabilityCandidate, CapabilityProposal } from "@arden-hq/protocol/chat";
import { isRecord } from "@arden-hq/std/json";

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const orNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

const LOOPBACK_HTTP = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i;

const isServerUrl = (value: unknown): value is string =>
  typeof value === "string" && (value.startsWith("https://") || LOOPBACK_HTTP.test(value));

export function capabilityProposalFromToolResultData(
  data: unknown
): CapabilityProposal | undefined {
  if (!isRecord(data)) return undefined;
  const candidates = data["candidates"];
  if (!Array.isArray(candidates) || candidates.length === 0) return undefined;
  const need = str(data["need"]);
  const rows: CapabilityCandidate[] = [];
  for (const candidate of candidates) {
    if (!isRecord(candidate)) continue;
    const kind = candidate["kind"];
    const id = candidate["id"];
    const title = candidate["title"];
    if (typeof id !== "string" || id.length === 0) continue;
    if (typeof title !== "string" || title.length === 0) continue;

    if (kind === "mcp_preset") {
      rows.push({
        kind,
        id,
        title,
        description: str(candidate["description"]),
        setup_url: orNull(candidate["setup_url"])
      });
      continue;
    }
    if (kind === "mcp_custom") {
      const url = candidate["url"];
      const auth = candidate["auth"];
      if (!isServerUrl(url)) continue;
      if (auth !== "oauth" && auth !== "none" && auth !== "headers") continue;
      rows.push({ kind, id, title, url, auth });
    }
  }
  return rows.length === 0 ? undefined : { need, candidates: rows };
}
