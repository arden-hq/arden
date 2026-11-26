import { create } from "zustand";
import { navigationYields } from "@/actions/navigationMode";
import { resolveSessionId } from "@/actions/session-roster";
import { switchSession } from "@/actions/sessions";
import { openMainSpace, type SpaceOpening, SPACE_OPENING } from "@/actions/spaces/detail";
import { beginNavigation } from "@/lib/navigation/navigationIntent";
import { takeReloadPlace } from "@/lib/navigation/reloadPlace";
import { selectRoute } from "@/lib/shell/route";
import { getState } from "@/stores";
import { SHELL_WORKSPACE } from "@/lib/shell/shellOwnership";

export interface LandingSteps {
  readonly reloadPlace: () => string | undefined;
  readonly openChat: (sessionId: string) => Promise<SpaceOpening>;
  readonly nothingOpen: () => boolean;
  readonly openMain: () => Promise<SpaceOpening>;
}

async function restoreChat(sessionId: string): Promise<SpaceOpening> {
  const intent = beginNavigation();
  const found = await resolveSessionId(sessionId).catch(() => null);
  if (navigationYields(intent, "automatic")) return "yielded";
  if (found === null) return "failed";
  await switchSession(sessionId);
  return "opened";
}

const STEPS: LandingSteps = {
  reloadPlace: takeReloadPlace,
  openChat: restoreChat,
  nothingOpen: () => {
    const state = getState();
    return state.workspace === null && selectRoute(state).workspace === SHELL_WORKSPACE.home;
  },
  openMain: () => openMainSpace("automatic")
};

export const useLanding = create<{ readonly failed: boolean }>(() => ({ failed: false }));

let landing: Promise<SpaceOpening> | null = null;

export function landWhereNothingIsOpen(steps: LandingSteps = STEPS): Promise<SpaceOpening> {
  if (useLanding.getState().failed) return Promise.resolve("failed");
  landing ??= land(steps)
    .catch((): SpaceOpening => "failed")
    .then((outcome) => {
      useLanding.setState({ failed: outcome === SPACE_OPENING.failed });
      return outcome;
    })
    .finally(() => {
      landing = null;
    });
  return landing;
}

export function forgetLandingFailure(): void {
  useLanding.setState({ failed: false });
}

export function retryLanding(steps: LandingSteps = STEPS): Promise<SpaceOpening> {
  forgetLandingFailure();
  return landWhereNothingIsOpen(steps);
}

async function land(steps: LandingSteps): Promise<SpaceOpening> {
  const sessionId = steps.reloadPlace();
  if (sessionId !== undefined) {
    const restored = await steps.openChat(sessionId);
    if (restored !== SPACE_OPENING.failed) return restored;
  }
  if (!steps.nothingOpen()) return "yielded";
  return steps.openMain();
}
