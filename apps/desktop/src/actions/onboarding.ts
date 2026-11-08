import { navigateToSpace, navigateToSession } from "@/actions/navigation";
import { provisionSession } from "@/actions/sessions";
import { getState } from "@/stores";

export async function startOnboardingChat(spaceId: string): Promise<void> {
  const session = await provisionSession(spaceId, {
    name: "Getting started",
    origin: "onboarding"
  }).catch(() => undefined);
  getState().setPref("onboarding", "done");
  if (session) await navigateToSession(session.session_id);
  else await navigateToSpace(spaceId);
}
