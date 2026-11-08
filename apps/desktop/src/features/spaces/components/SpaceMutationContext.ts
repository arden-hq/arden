import { createContext, useContext } from "react";

export const SpaceMutationContext = createContext(true);
export const useSpaceMutable = (): boolean => useContext(SpaceMutationContext);
