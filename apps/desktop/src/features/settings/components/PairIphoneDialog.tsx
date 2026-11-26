import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { useMutationState } from "@/hooks/useMutationState";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { useCallback, useState, type ReactNode } from "react";
import { useTimeout } from "@/lib/react/useTimeout";
import {
  createRelayPairOfferApi,
  decideRelayPairApi,
  getRelayStatusApi,
  RELAY_PAIR_REQUEST,
  type RelayPairOffer,
  type RelayPairRequest,
  type RelayStatus
} from "@/api/relay";
import { Button } from "@/components/ui/Button";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { showNotice } from "@/lib/toast/toast";
import { Dialog } from "@/components/ui/Dialog";
import { Stack } from "@/components/layout/Layout";
import { Text } from "@/components/layout/Text";
import { QrCode, QrPlaceholder } from "@/components/layout/QrCode";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";
import { APPROVAL_DECISION } from "@/domain/approval/approvalDecision";

const POLL_MS = 1_000;
const REFRESH_BEFORE_MS = 30_000;
const PAIRED_HOLD_MS = 1_400;

type PairRequest = RelayPairRequest;

export function PairIphoneDialog({
  open,
  onClose,
  onStatus
}: {
  open: boolean;
  onClose: (denial?: Promise<void>) => void;
  onStatus: (status: RelayStatus) => void;
}): React.JSX.Element {
  const [offer, setOffer] = useState<RelayPairOffer>();
  const [offerFailed, setOfferFailed] = useState(false);
  const [request, setRequest] = useState<PairRequest | null>(null);
  const [left, setLeft] = useState(false);
  const [paired, setPaired] = useState<string>();
  const { busy, run } = useMutationState();

  const refreshOffer = useCallback(async () => {
    setOfferFailed(false);
    try {
      setOffer(await createRelayPairOfferApi());
    } catch {
      setOffer(undefined);
      setOfferFailed(true);
    }
  }, []);

  useVisibilityPoll(async () => {
    if (!open || paired !== undefined) return;
    const status = await getRelayStatusApi().catch(() => undefined);
    if (status === undefined) return;
    onStatus(status);
    const next =
      status.pair_request.kind === RELAY_PAIR_REQUEST.waiting ? status.pair_request : null;
    if (next === null && request !== null) setLeft(true);
    if (next !== null) setLeft(false);
    setRequest(next);
    if (next !== null || offerFailed) return;
    const stale =
      offer === undefined || Date.parse(offer.expires_at) - Date.now() < REFRESH_BEFORE_MS;
    if (stale || request !== null) await refreshOffer();
  }, POLL_MS);

  useTimeout(() => onClose(), paired === undefined ? null : PAIRED_HOLD_MS, {
    restartOn: [paired]
  });

  const decide = async (allow: boolean) => {
    if (request === null) return;
    await run(
      async () => {
        const status = await decideRelayPairApi(request.dev, allow);
        onStatus(status);
        if (allow) setPaired(request.name);
        else {
          setRequest(null);
          void refreshOffer();
        }
      },
      {
        describe: (error) =>
          reportActionFailure(allow ? "allow iPhone pairing" : "deny iPhone pairing", error),
        onError: (detail) =>
          showNotice({
            title: allow ? "Couldn’t allow your iPhone" : "Couldn’t turn your iPhone away",
            detail
          })
      }
    );
  };

  const close = () => {
    onClose(request !== null && paired === undefined ? decide(false) : undefined);
  };

  const step = pairStep({
    paired,
    request,
    busy,
    decide: (allow) => void decide(allow),
    offer,
    offerFailed,
    left,
    retry: () => void refreshOffer(),
    close
  });

  return (
    <Dialog
      open={open}
      elevated
      ariaLabel="Pair an iPhone"
      size="sm"
      onClose={close}
      header={{ title: step.title, closable: false }}
      footer={step.footer}
      swapKey={step.key}
    >
      {step.body}
    </Dialog>
  );
}

function pairStep({
  paired,
  request,
  busy,
  decide,
  offer,
  offerFailed,
  left,
  retry,
  close
}: {
  paired: string | undefined;
  request: PairRequest | null;
  busy: boolean;
  decide: (allow: boolean) => void;
  offer: RelayPairOffer | undefined;
  offerFailed: boolean;
  left: boolean;
  retry: () => void;
  close: () => void;
}): { key: string; title: string; body: ReactNode; footer?: ReactNode } {
  if (paired !== undefined) return { key: "paired", title: `${paired} is paired`, body: null };
  if (request !== null) {
    return {
      key: "compare",
      title: "Compare codes",
      body: (
        <Stack gap="md" centered>
          <Text as="div" size="display" tone="ink" tabular label={request.code.split("").join(" ")}>
            {request.code.slice(0, 3)} {request.code.slice(3)}
          </Text>
          <Text size="label" tone="muted">
            {DECISION_WORD.allow} {request.name} if it shows the same code.
          </Text>
        </Stack>
      ),
      footer: (
        <ApprovalDecisionRow
          devicePermission={{ name: request.name }}
          focusDecision="always_allow"
          disabled={busy}
          onDecision={(decision) => {
            if (decision === APPROVAL_DECISION.alwaysAllow) decide(true);
            if (decision === APPROVAL_DECISION.reject) decide(false);
          }}
        />
      )
    };
  }
  return {
    key: "scan",
    title: "Pair an iPhone",
    body: (
      <Stack gap="md" centered>
        <PairQr offer={offer} failed={offerFailed} retry={retry} />
        <Text size="label" tone="muted">
          {left
            ? "Your iPhone stopped waiting. Scan again to pair."
            : "Scan with Arden on your iPhone."}
        </Text>
      </Stack>
    ),
    footer: (
      <Button variant="quiet" onClick={close}>
        Close
      </Button>
    )
  };
}

function PairQr({
  offer,
  failed,
  retry
}: {
  offer: RelayPairOffer | undefined;
  failed: boolean;
  retry: () => void;
}) {
  if (failed) {
    return (
      <QrPlaceholder>
        <Text size="label" tone="muted">
          Can’t reach the relay.
        </Text>
        <Button size="sm" variant="quiet" onClick={retry}>
          Try again
        </Button>
      </QrPlaceholder>
    );
  }
  if (offer === undefined) return <QrPlaceholder busy />;
  return <QrCode value={offer.link} label="Pairing code for Arden on iPhone" />;
}
