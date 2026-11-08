import { useMemo, useState } from "react";
import { attempt } from "@arden-hq/std/attempt";
import { HomeRoom } from "@/components/layout/HomeLayout";
import { InlineError } from "@/components/ui/InlineError";
import { HOME_LETTER_AUTOMATION_REF } from "@arden-hq/protocol/automations";
import { runAutomation, toggleAutomation } from "@/actions/automations";
import { useAutomations } from "@/stores/server-lists";
import { showNotice } from "@/lib/toast/toast";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { useHomeLetter } from "@/features/home/hooks/useHomeLetter";
import { useHomeProposalsRead, useTodayOffers } from "@/features/home/hooks/useHomeProposals";
import { HomeLetters } from "./HomeLetters";
import { HomeTodayOffers } from "./HomeOffer";
import { LoadingMark } from "@/components/domain/LoadingMark";
import { useLoadingSlot } from "@/components/ui/useLoadingSlot";
import "./Home.css";

export function Home() {
  const { state, reload } = useHomeLetter();
  useHomeProposalsRead();
  const letters = state.phase === "ready" ? state.data.letters : undefined;
  const cited = useMemo(
    () =>
      new Set(
        (letters ?? []).flatMap((letter) =>
          letter.sources.flatMap((source) =>
            source.kind === "offer" ? [source.offer.offer_id] : []
          )
        )
      ),
    [letters]
  );
  const todayOffers = useTodayOffers(cited);
  const letterSlot = useLoadingSlot(state.phase === "loading");
  const [writeAsked, setWriteAsked] = useState(false);
  const automationList = useAutomations();
  const lettersPaused =
    automationList?.find((automation) => automation.task_id === HOME_LETTER_AUTOMATION_REF)
      ?.enabled === false;
  const resumeLetters = async () => {
    try {
      await toggleAutomation(HOME_LETTER_AUTOMATION_REF);
    } catch (error) {
      showNotice(
        {
          title: "Couldn’t resume the letters",
          detail: reportActionFailure("resume the Home letters", error, {
            refused: "Reopen Home and try Resume again."
          }),
          status: { word: "failed", tone: "danger" }
        },
        "home-resume-letters"
      );
    }
  };
  const writeNow = async () => {
    setWriteAsked(true);
    await attempt(() => runAutomation(HOME_LETTER_AUTOMATION_REF))
      .catch((error: unknown) => {
        showNotice(
          {
            title: "Couldn’t start the letter",
            detail: reportActionFailure("write the Home letter now", error, {
              refused: "If a letter is already being written, Home shows it when it’s done."
            }),
            status: { word: "failed", tone: "danger" }
          },
          "home-write-now"
        );
      })
      .finally(() => {
        reload();
        setWriteAsked(false);
      });
  };
  return (
    <div className="mission-control">
      {/* The loader and the error sit at the reading
          measure; the letters below are their own column, today in its middle. */}
      <HomeRoom>
        <div className="mission-control__top reading-column">
          {state.phase === "error" ? (
            <InlineError onRetry={reload}>Couldn’t load Home.</InlineError>
          ) : (
            !(state.phase === "ready" && !letterSlot.holding) && (
              <LoadingMark shown={letterSlot.shown} label="Loading the letter…" block />
            )
          )}
        </div>
        {state.phase === "ready" && !letterSlot.holding && (
          <HomeLetters
            letters={state.data.letters}
            generation={state.data.generation}
            nextAt={state.data.next_at}
            refresh={state.refresh}
            onRetry={reload}
            onWriteNow={() => void writeNow()}
            paused={lettersPaused}
            onResume={() => void resumeLetters()}
            writeAsked={writeAsked}
            today={todayOffers.length > 0 ? <HomeTodayOffers rows={todayOffers} /> : undefined}
          />
        )}
      </HomeRoom>
    </div>
  );
}
