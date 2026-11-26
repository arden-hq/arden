import type { LocalModelInstall } from "@arden-hq/protocol/local-models";
import type { LocalModelInfo } from "@arden-hq/protocol/local-models";

export const LOCAL_MODEL_INSTALL_STATE = {
  failed: "failed",
  stopped: "stopped",
  absent: "absent",
  downloading: "downloading",
  noSpace: "no_space",
  installed: "installed"
} as const satisfies Record<string, LocalModelInstall["state"]>;

export const LOCAL_MODEL_INFO_KIND = {
  decision: "decision",
  embedding: "embedding"
} as const satisfies Record<string, LocalModelInfo["kind"]>;

export const LOCAL_MODEL_INSTALL_REASON = {
  network: "network",
  hash: "hash",
  disk: "disk"
} as const;
