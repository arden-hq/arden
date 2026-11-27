import {
  computerRoutes,
  type ComputerPreview,
  type ComputerSetup,
  type ComputerStatus
} from "@arden-hq/protocol/computer";
import { apiJson } from "./core";

export function readComputerSetup(signal?: AbortSignal): Promise<ComputerSetup> {
  return apiJson<ComputerSetup>(computerRoutes.setup, { signal });
}

export function changeComputerSetup(
  action: "install" | "stopInstall" | "permissions"
): Promise<ComputerSetup> {
  return apiJson<ComputerSetup>(computerRoutes[action], { method: "POST" });
}

export function readComputerStatus(signal?: AbortSignal): Promise<ComputerStatus> {
  return apiJson<ComputerStatus>(computerRoutes.status, { signal });
}

export function changeComputerControl(action: "pause" | "resume"): Promise<ComputerStatus> {
  return apiJson<ComputerStatus>(computerRoutes[action], { method: "POST" });
}

export function readComputerPreview(signal?: AbortSignal): Promise<ComputerPreview | null> {
  return apiJson<ComputerPreview | null>(computerRoutes.preview, { signal });
}
