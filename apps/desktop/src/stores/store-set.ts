import type { StoreApi } from "zustand";
import type { Actions, State } from "@/stores/types";

export type StoreSet = StoreApi<State & Actions>["setState"];
