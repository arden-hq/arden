import { useCallback } from "react";
import { memoryActorWords } from "@/domain/memory/actorWords";
import { useAutomations } from "@/stores/server-lists";

export function useActorWords(): (actor: string) => string {
  const automations = useAutomations();
  return useCallback((actor) => memoryActorWords(actor, automations), [automations]);
}
