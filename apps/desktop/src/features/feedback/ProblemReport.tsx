import { attempt } from "@arden-hq/std/attempt";
import { useMutationState } from "@/hooks/useMutationState";
import { Spinner } from "@/components/ui/Spinner";
import { ICON } from "@/lib/theme/icons";
import { useCallback, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import { Dialog } from "@/components/ui/Dialog";
import { feedbackBridge, serviceBridge } from "@/lib/desktop/bridge";
import { useServiceAbout } from "@/lib/desktop/serviceAbout";
import {
  PROBLEM_REPORT_EVENT,
  serviceScreenStore,
  type ReportedProblem,
  type ServiceScreen,
  SERVICE_SCREEN_KIND
} from "@/lib/desktop/serviceScreen";
import { isRecord } from "@arden-hq/std/json";
import { MOTION, ROUTE_FADE_TRANSITION } from "@/lib/motion/tokens";
import { Button } from "@/components/ui/Button";
import { Check, Cloud } from "@/components/icons";
import { prepareCapture, settledScreen } from "./capture";
import type { Report } from "./model";
import "@/features/feedback/problemReport.css";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { Checkbox } from "@/components/ui/Checkbox";
import { CheckboxRow, CheckboxRows, CheckboxPreview } from "@/components/layout/CheckboxRows";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { ProblemReportLayout } from "@/components/layout/ProblemReportLayout";
import { InlineError } from "@/components/ui/InlineError";
import { cutText } from "@arden-hq/std/text";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { EDGE_SCROLL_LOOK } from "@/components/ui/EdgeScrollValues";
import { useEventListener } from "@/lib/react/useEventListener";
import { useSubscription } from "@/lib/react/useSubscription";
import { FEEDBACK_RECEIPT_STATUS } from "@/features/feedback/model";

const PHASE = {
  closed: "closed",
  capturing: "capturing",
  form: "form",
  sending: "sending",
  sent: "sent",
  queued: "queued"
} as const;
type Phase = (typeof PHASE)[keyof typeof PHASE];
type Item = "what" | "app" | "log" | "screenshot";

const DEFAULT_ITEMS: Record<Item, boolean> = {
  what: true,
  app: true,
  log: true,
  screenshot: false
};

export function ProblemReport(): React.JSX.Element | null {
  const bridge = feedbackBridge();
  const about = useServiceAbout();
  const [phase, setPhase] = useState<Phase>("closed");
  const [failure, setFailure] = useState<ReportedProblem | undefined>();
  const [items, setItems] = useState(DEFAULT_ITEMS);
  const [comment, setComment] = useState("");
  const [email, setEmail] = useState("");
  const [log, setLog] = useState<string[] | undefined>();
  const [shot, setShot] = useState<string | undefined>();
  const [preview, setPreview] = useState(false);
  const { error, fail: setError } = useMutationState();
  const reducedMotion = useReducedMotionConfig() ?? false;

  const attemptRef = useRef(0);
  const close = useCallback(() => {
    attemptRef.current += 1;
    setPhase("closed");
  }, []);
  const shown = phase !== PHASE.closed && phase !== PHASE.capturing;
  const [lastShown, setLastShown] = useState<Phase>("form");
  if (shown && lastShown !== phase) setLastShown(phase);

  const open = useCallback(
    async (problem?: ReportedProblem) => {
      if (!bridge) return;
      const attemptId = ++attemptRef.current;
      const screen = serviceScreenStore.getSnapshot();
      setFailure(problem ?? serviceProblem(screen));
      setComment("");
      setItems(DEFAULT_ITEMS);
      setPreview(false);
      setError(null);
      setShot(undefined);
      setLog(undefined);
      setPhase("capturing");
      await settledScreen();
      if (attemptRef.current !== attemptId) return;
      const [picture, lines] = await Promise.all([
        bridge
          .capture({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight })
          .then(prepareCapture)
          .catch(() => undefined),
        bridge.problemLog().catch(() => [])
      ]);
      if (attemptRef.current !== attemptId) return;
      setShot(picture);
      setLog(lines);
      setPhase("form");
    },
    [bridge, setError]
  );

  useEventListener(
    window,
    PROBLEM_REPORT_EVENT,
    (event) => void open(event instanceof CustomEvent ? reportedProblem(event.detail) : undefined)
  );
  useSubscription(() => serviceBridge().onReportProblem(() => void open()), [open]);

  if (!bridge) return null;
  const view = shown ? phase : lastShown;
  const busy = view === PHASE.sending;
  const reason = failure?.reason ?? "stopped";
  const detail = failure?.detail ?? "";
  const hasProblem = items.what || items.log;
  const sendable = hasProblem || comment.trim() !== "" || (items.screenshot && shot !== undefined);

  async function send(): Promise<void> {
    if (!bridge) return;
    const attemptId = attemptRef.current;
    setPhase("sending");
    setError(null);
    const report: Report = {
      id: crypto.randomUUID(),
      category: "bug",
      comment: comment.trim(),
      email: email.trim(),
      screenshots: items.screenshot && shot !== undefined ? [shot] : [],
      annotations: [],
      withDiagnostics: items.app,
      ...(hasProblem
        ? {
            problem: {
              reason: items.what ? reason : "unspecified",
              detail: items.what ? detail.slice(0, 1000) : "",
              log: items.log ? (log ?? []) : null
            }
          }
        : {})
    };
    await attempt(() => bridge.submit(report))
      .then((receipt) => {
        if (attemptRef.current === attemptId)
          setPhase(receipt.status === FEEDBACK_RECEIPT_STATUS.sent ? "sent" : "queued");
      })
      .catch((error: unknown) => {
        if (attemptRef.current !== attemptId) return;
        setPhase("form");
        setError(`Couldn’t send the report. ${reportActionFailure("send problem report", error)}`);
      });
  }

  const toggle = (item: Item) => (checked: boolean) =>
    setItems((current) => ({ ...current, [item]: checked }));
  const shortDetail = cutText(detail, 70);

  const swap = {
    initial: { opacity: 0 },
    animate: { opacity: 1 },
    transition: reducedMotion ? { duration: MOTION.reduced } : ROUTE_FADE_TRANSITION
  };

  return (
    <Dialog open={shown} onClose={close} size="md" ariaLabel="Report a problem">
      <ProblemReportLayout>
        <AnimatePresence initial={false}>
          {view === PHASE.sent || view === PHASE.queued ? (
            <motion.div className="problem-sheet__done" key="done" {...swap}>
              <div className="problem-sheet__ok" role="status">
                {view === PHASE.sent ? <Check size={ICON.MD} /> : <Cloud size={ICON.MD} />}
                {view === PHASE.sent
                  ? "Thanks, we got it."
                  : "Saved. We’ll send it when you’re online."}
              </div>
              <p>{doneNote(view, email.trim())}</p>
              <div className="problem-sheet__foot">
                <span className="problem-sheet__left" />
                <Button variant="primary" size="md" onClick={close}>
                  Done
                </Button>
              </div>
            </motion.div>
          ) : (
            <motion.form
              key="form"
              {...swap}
              onSubmit={(event) => {
                event.preventDefault();
                if (!busy && sendable) void send();
              }}
            >
              <h4>Report a problem</h4>
              <p className="problem-sheet__sub">
                Goes to the Arden team. Everything that’s sent is listed below.
              </p>
              <Textarea
                rows={3}
                placeholder="What were you doing? (optional)"
                aria-label="What were you doing?"
                maxLength={4000}
                value={comment}
                disabled={busy}
                onChange={(event) => setComment(event.target.value)}
              />
              <div className="problem-sheet__label">Sent with it</div>
              <CheckboxRows>
                <CheckboxRow
                  muted={!items.what}
                  checkbox={
                    <Checkbox checked={items.what} disabled={busy} onChange={toggle("what")} />
                  }
                  label="What went wrong"
                  detail={
                    <>
                      <code>{reason}</code>
                      {shortDetail !== "" && `, ${shortDetail}`}
                    </>
                  }
                />
                <CheckboxRow
                  muted={!items.app}
                  checkbox={
                    <Checkbox checked={items.app} disabled={busy} onChange={toggle("app")} />
                  }
                  label="App and Mac"
                  detail={
                    <>
                      Arden {about.version}, {about.system}
                    </>
                  }
                />
                <CheckboxRow
                  muted={!items.log}
                  checkbox={
                    <Checkbox checked={items.log} disabled={busy} onChange={toggle("log")} />
                  }
                  label="Arden’s log"
                  detail={
                    log === undefined || log.length === 0
                      ? "No log on this Mac yet"
                      : `Last ${log.length} lines, secrets and message text removed`
                  }
                  end={
                    log !== undefined && log.length > 0 ? (
                      <Button
                        variant="bare"
                        className="problem-sheet__peek"
                        onClick={(event) => {
                          event.preventDefault();
                          setPreview(!preview);
                        }}
                      >
                        {preview ? "Hide" : "Preview"}
                      </Button>
                    ) : undefined
                  }
                />
                {preview && log !== undefined && (
                  <CheckboxPreview>
                    <EdgeScroll look={EDGE_SCROLL_LOOK.logBody} aria-label="Log as sent">
                      {log.map((line, index) => (
                        <LogLine key={index} line={line} />
                      ))}
                    </EdgeScroll>
                  </CheckboxPreview>
                )}
                <CheckboxRow
                  muted={!items.screenshot}
                  checkbox={
                    <Checkbox
                      checked={items.screenshot}
                      disabled={busy || shot === undefined}
                      onChange={toggle("screenshot")}
                    />
                  }
                  label="Screenshot of this window"
                  detail={screenshotNote(shot, items.screenshot)}
                />
              </CheckboxRows>
              <div className="problem-sheet__label">Email for a reply (optional)</div>
              <Input
                type="email"
                placeholder="you@example.com"
                maxLength={254}
                value={email}
                disabled={busy}
                onChange={(event) => setEmail(event.target.value)}
              />
              {error !== null && <InlineError>{error}</InlineError>}
              <div className="problem-sheet__foot">
                <span className="problem-sheet__left">Also in Send feedback</span>
                <Button variant="ghost" size="md" disabled={busy} onClick={close}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="md" disabled={busy || !sendable}>
                  {busy ? (
                    <>
                      <Spinner tone="current" delay={false} />
                      Sending…
                    </>
                  ) : (
                    "Send"
                  )}
                </Button>
              </div>
            </motion.form>
          )}
        </AnimatePresence>
      </ProblemReportLayout>
    </Dialog>
  );
}

function serviceProblem(screen: ServiceScreen): ReportedProblem | undefined {
  if (screen.kind !== SERVICE_SCREEN_KIND.cantStart && screen.kind !== SERVICE_SCREEN_KIND.outage)
    return undefined;
  if (screen.failure === undefined) return undefined;
  return { reason: screen.failure.reason, detail: screen.failure.detail ?? "" };
}

function reportedProblem(value: unknown): ReportedProblem | undefined {
  if (!isRecord(value)) return undefined;
  const { reason, detail } = value;
  return typeof reason === "string" && /^[a-z_]{1,64}$/.test(reason) && typeof detail === "string"
    ? { reason, detail }
    : undefined;
}

const PHASE_2 = { sent: "sent", queued: "queued" } as const;
type PhaseValue = (typeof PHASE_2)[keyof typeof PHASE_2];

function doneNote(phase: PhaseValue, email: string): string {
  if (phase === PHASE_2.queued) return "It’s kept on this Mac. Nothing else to do.";
  return email === "" ? "We’ll look into it." : `We’ll write back to ${email} if we need more.`;
}

function screenshotNote(shot: string | undefined, ticked: boolean): string {
  if (shot === undefined) return "Couldn’t capture this window";
  return ticked
    ? "This window as it was when you opened the report"
    : "Off. The window only shows this error.";
}

function LogLine({ line }: { readonly line: string }): React.JSX.Element {
  const parts = line.split(/(\[removed(?: \d+ (?:chars|items))?\]|\[email\])/);
  return (
    <div>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <span key={index} className="problem-sheet__rm">
            {part.slice(1, -1)}
          </span>
        ) : (
          part
        )
      )}
    </div>
  );
}
