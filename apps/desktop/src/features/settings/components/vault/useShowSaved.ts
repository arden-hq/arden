import { useMutationState } from "@/hooks/useMutationState";
import { showSavedError } from "@/domain/vault/vaultWords";
import { vaultBridge } from "@/lib/desktop/bridge";
import { VAULT_SHOW_SAVED_KIND } from "@/lib/desktop/bridgeValues";

type Request = Parameters<ReturnType<typeof vaultBridge>["showSaved"]>[0];

export function useShowSaved(request: Request): {
  showSaved: () => Promise<string | undefined>;
  error: string | undefined;
} {
  const asking = useMutationState();
  const showSaved = async (): Promise<string | undefined> => {
    const shown: { value?: string } = {};
    await asking.run(
      async () => {
        const answer = await vaultBridge().showSaved(request);
        if (answer.kind === VAULT_SHOW_SAVED_KIND.shown) shown.value = answer.value;
        else asking.fail(showSavedError(answer.kind) ?? null);
      },
      () => showSavedError("failed") ?? ""
    );
    return shown.value;
  };
  return { showSaved, error: asking.error ?? undefined };
}
