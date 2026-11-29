import { apiDecoded } from "@/api/core";
import {
  sourceTitleDecoders,
  sourceTitleRoute,
  type SourceMetadata,
  type SourceMetadataInput
} from "@arden-hq/protocol/source-titles";

const pending = new Map<string, Promise<readonly SourceMetadata[]>>();
export async function readSourceReferences(
  sources: readonly SourceMetadataInput[]
): Promise<readonly SourceMetadata[]> {
  if (sources.length > 50) {
    const result: SourceMetadata[] = [];
    for (let offset = 0; offset < sources.length; offset += 50) {
      result.push(...(await readSourceReferences(sources.slice(offset, offset + 50))));
    }
    return result;
  }
  const key = JSON.stringify(sources);
  const held = pending.get(key);
  if (held) return held;
  const value = apiDecoded(sourceTitleRoute, sourceTitleDecoders.response, {
    method: "POST",
    body: JSON.stringify({ sources })
  }).then((result) => result.sources);
  pending.set(key, value);
  try {
    return await value;
  } finally {
    pending.delete(key);
  }
}
