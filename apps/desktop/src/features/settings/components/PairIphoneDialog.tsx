import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { useMutationState } from "@/hooks/useMutationState";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { useCallback, useState } from "react";
import { useTimeout } from "@/lib/react/useTimeout";
import { encode } from "uqr";
import {
  createRelayPairOfferApi,
  decideRelayPairApi,
  getRelayStatusApi,
  type RelayPairOffer,
  type RelayStatus
} from "@/api/relay";
import { Button } from "@/components/ui/Button";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { showNotice } from "@/lib/toast/toast";
import { PageModal } from "@/components/ui/PageModal";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";
import { APPROVAL_DECISION } from "@/domain/approval/approvalDecision";

const POLL_MS = 1_000;
const REFRESH_BEFORE_MS = 30_000;
const PAIRED_HOLD_MS = 1_400;

type PairRequest = NonNullable<RelayStatus["pair_request"]>;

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
    const next = status.pair_request;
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

  return (
    <PageModal open={open} elevated ariaLabel="Pair an iPhone" size="sm" onClose={close}>
      <div className="pair-dialog">
        <PairStep
          paired={paired}
          request={request}
          busy={busy}
          decide={(allow) => void decide(allow)}
          offer={offer}
          offerFailed={offerFailed}
          left={left}
          retry={() => void refreshOffer()}
          close={close}
        />
      </div>
    </PageModal>
  );
}

function PairStep({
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
}) {
  if (paired !== undefined) {
    return (
      <div className="pair-dialog__done" role="status">
        <h2>{paired} is paired</h2>
      </div>
    );
  }
  if (request !== null) {
    return (
      <>
        <div className="pair-dialog__body">
          <h2>Compare codes</h2>
          <div className="pair-dialog__code" aria-label={request.code.split("").join(" ")}>
            {request.code.slice(0, 3)} {request.code.slice(3)}
          </div>
          <p>
            {DECISION_WORD.allow} {request.name} if it shows the same code.
          </p>
        </div>
        <ApprovalDecisionRow
          devicePermission={{ name: request.name }}
          focusDecision="always_allow"
          disabled={busy}
          onDecision={(decision) => {
            if (decision === APPROVAL_DECISION.alwaysAllow) decide(true);
            if (decision === APPROVAL_DECISION.reject) decide(false);
          }}
        />
      </>
    );
  }
  return (
    <>
      <div className="pair-dialog__body">
        <h2>Pair an iPhone</h2>
        <PairQr offer={offer} failed={offerFailed} retry={retry} />
        <p>
          {left
            ? "Your iPhone stopped waiting. Scan again to pair."
            : "Scan with Arden on your iPhone."}
        </p>
      </div>
      <footer>
        <Button variant="quiet" onClick={close}>
          Close
        </Button>
      </footer>
    </>
  );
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
      <div className="pair-dialog__qr pair-dialog__qr--empty">
        <p>Can’t reach the relay.</p>
        <Button size="sm" variant="quiet" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  }
  if (offer === undefined)
    return <div className="pair-dialog__qr pair-dialog__qr--empty" aria-busy="true" />;
  return <QrCode value={offer.link} label="Pairing code for Arden on iPhone" />;
}

function QrCode({ value, label }: { value: string; label: string }) {
  const { data, size } = encode(value, { border: 2 });
  const path = data
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : "")))
    .join("");
  return (
    <svg
      className="pair-dialog__qr"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} className="settings-qr-light" />
      <path d={path} className="settings-qr-dark" />
    </svg>
  );
}
