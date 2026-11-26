import { useMutationState } from "@/hooks/useMutationState";
import { showSavedError } from "@/domain/vault/vaultWords";
import { vaultBridge } from "@/lib/desktop/bridge";

type Request = Parameters<ReturnType<typeof vaultBridge>["showSaved"]>[0];

/**
 * The eye of an edit dialog's secret field: asks the main process for the saved key or password
 * (it asks for Touch ID) and hands it to the field. `error` says why nothing was shown.
 */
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
        if (answer.kind === "shown") shown.value = answer.value;
        else asking.fail(showSavedError(answer.kind) ?? null);
      },
      () => showSavedError("failed") ?? ""
    );
    return shown.value;
  };
  return { showSaved, error: asking.error ?? undefined };
}
