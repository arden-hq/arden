import { createContext, useContext } from "react";
import type { SpaceMarkLook } from "@arden-hq/protocol/spaces";
import type { SpaceMarkState } from "./causticRenderer";
import { DEFAULT_LOOK } from "./spaceLook";

export const SpaceStates = createContext<ReadonlyMap<string, SpaceMarkState>>(new Map());

export function useSpaceMarkState(spaceKey: string): SpaceMarkState {
  return useContext(SpaceStates).get(spaceKey) ?? "idle";
}

export const SpaceLooks = createContext<ReadonlyMap<string, SpaceMarkLook>>(new Map());

export function useSpaceLook(spaceKey: string): SpaceMarkLook {
  return useContext(SpaceLooks).get(spaceKey) ?? DEFAULT_LOOK;
}
