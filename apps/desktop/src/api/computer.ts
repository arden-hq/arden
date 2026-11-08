import {
  computerDecoders,
  computerRoutes,
  type ComputerPreview,
  type ComputerStatus
} from "@arden-hq/protocol/computer";
import { apiDecoded } from "./core";
import type { ComputerSetup } from "@arden-hq/protocol/computer";

export function readComputerSetup(signal?: AbortSignal): Promise<ComputerSetup> {
  return apiDecoded(computerRoutes.setup, computerDecoders.setup, { signal });
}

export function changeComputerSetup(
  action: "install" | "stopInstall" | "permissions"
): Promise<ComputerSetup> {
  return apiDecoded(computerRoutes[action], computerDecoders.setup, { method: "POST" });
}

export function readComputerStatus(signal?: AbortSignal): Promise<ComputerStatus> {
  return apiDecoded(computerRoutes.status, computerDecoders.status, { signal });
}

export function changeComputerControl(action: "pause" | "resume"): Promise<ComputerStatus> {
  return apiDecoded(computerRoutes[action], computerDecoders.status, { method: "POST" });
}

export function readComputerPreview(signal?: AbortSignal): Promise<ComputerPreview | null> {
  return apiDecoded(computerRoutes.preview, computerDecoders.preview, { signal });
}
