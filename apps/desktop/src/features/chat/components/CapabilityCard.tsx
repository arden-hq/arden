import { MCP_AUTH_MODE, MCP_OFFER_OUTCOME } from "@/lib/protocolValues/mcp";
import { useState } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import { MCP_SIGN_IN_ACTION, type McpServer } from "@arden-hq/protocol/mcp";
import { useMcpServers } from "@/stores/server-lists";
import type { CapabilityCandidate, CapabilityProposal } from "@arden-hq/protocol/chat";
import { connectMcpPreset, connectMcpServer } from "@/actions/connections";
import { declineMcpOffer, type McpOfferRecord } from "@/api/mcp";
import { useConnectionAnswer, useOfferRecord } from "@/features/chat/lib/connectionAnswer";
import { ChevronRight, Plug } from "@/components/icons";
import { CardContent, CardHead } from "@/components/ui/CardParts";
import { Button } from "@/components/ui/Button";
import {
  ChoicePills,
  SettledCard,
  SettledCardPart,
  SettledCardSection
} from "@/components/ui/SettledCard";
import { settledClock } from "@/lib/format/format";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import {
  candidateAction,
  connectedCandidateTitle,
  presetConnectionState,
  urlConnectionState,
  CANDIDATE_CONNECTION_STATE
} from "@/stores/mcp-connections";
import { CORNER } from "@/components/layout/corners";
import { CAPABILITY_CANDIDATE_KIND, CONNECTION_ARRIVAL_OUTCOME } from "@/lib/protocolValues/chat";

export function CapabilityCard({
  toolCallId,
  proposal,
  connect = connectMcpPreset,
  connectServer = connectMcpServer
}: {
  toolCallId: string;
  proposal: CapabilityProposal;
  connect?: typeof connectMcpPreset;
  connectServer?: typeof connectMcpServer;
}): React.JSX.Element {
  const openPanel = useStore((s) => s.openPanel);
  const servers = useMcpServers();
  const sessionId = useStore((s) => s.currentSessionId);
  const answer = useConnectionAnswer(toolCallId);
  const record = useOfferRecord(sessionId, toolCallId);
  const [justDeclined, setJustDeclined] = useState(false);
  const [seenOpen, setSeenOpen] = useState(false);
  const liveTitle =
    record === null ? connectedCandidateTitle(servers, proposal.candidates) : undefined;
  const answered =
    answer !== undefined ||
    justDeclined ||
    (record !== undefined && record !== null && record.outcome !== null) ||
    liveTitle !== undefined;
  if (!answered && !seenOpen) setSeenOpen(true);

  if (answered) {
    const title =
      answer?.server ??
      liveTitle ??
      proposal.candidates.map((candidate) => candidate.title).join(", ");
    let chosen = liveTitle;
    if (record?.outcome === MCP_OFFER_OUTCOME.connected) chosen = title;
    if (answer?.outcome === CONNECTION_ARRIVAL_OUTCOME.connected) chosen = answer.server;
    return (
      <OfferedCard
        proposal={proposal}
        chosen={chosen}
        outcome={
          answer?.outcome ?? record?.outcome ?? (liveTitle === undefined ? "declined" : "connected")
        }
        at={answer?.offered_at ?? record?.offered_at}
        settledAt={answer?.at}
        fresh={seenOpen}
      />
    );
  }
  const decline = () => {
    if (sessionId === null) return;
    setJustDeclined(true);
    void declineMcpOffer(sessionId, toolCallId).catch(() => setJustDeclined(false));
  };

  const openIntegrations = () => openPanel({ panel: "settings", tab: "integrations" });
  const choice = (candidate: CapabilityCandidate) => {
    switch (candidate.kind) {
      case CAPABILITY_CANDIDATE_KIND.mcpPreset:
        return <PresetChoice candidate={candidate} servers={servers} connect={connect} />;
      case CAPABILITY_CANDIDATE_KIND.mcpCustom:
        return (
          <CustomChoice
            candidate={candidate}
            servers={servers}
            connect={connectServer}
            onDecline={record === null || record === undefined ? undefined : decline}
            onOpen={openIntegrations}
          />
        );
    }
  };

  return (
    <section className="board-capability" {...CORNER.shell} aria-label="Connection required">
      <div>
        <CardHead
          title={
            <div className="board-capability__copy">
              <strong>Choose a connection</strong>
              <p>{proposal.need}</p>
            </div>
          }
        />
      </div>
      <CardContent kind="security">
        <ul className="board-capability__list">
          {proposal.candidates.map((candidate) => (
            <li key={candidate.id}>{choice(candidate)}</li>
          ))}
        </ul>
      </CardContent>
    </section>
  );
}

function OfferedCard({
  proposal,
  chosen,
  outcome,
  at,
  settledAt,
  fresh
}: {
  proposal: CapabilityProposal;
  chosen: string | undefined;
  outcome: NonNullable<McpOfferRecord["outcome"]>;
  at: string | undefined;
  settledAt: string | undefined;
  fresh: boolean;
}) {
  return (
    <SettledCard fresh={fresh}>
      <SettledCardSection>
        {outcome === MCP_OFFER_OUTCOME.expired && (
          <SettledCardPart kind="note">
            <p className="ask-fold__note">Offer expired</p>
          </SettledCardPart>
        )}
        <SettledCardPart kind="question">
          <p className="ask-fold__question">
            {proposal.need}
            {at !== undefined && <span className="ask-fold__time">Offered {settledClock(at)}</span>}
            {settledAt !== undefined && (
              <span className="ask-fold__time">Answered {settledClock(settledAt)}</span>
            )}
          </p>
        </SettledCardPart>
        <ChoicePills
          pills={[
            ...proposal.candidates.map((candidate) => ({
              label: candidate.title,
              chosen: candidate.title === chosen
            })),
            { label: "Not now", chosen: outcome === MCP_OFFER_OUTCOME.declined }
          ]}
        />
      </SettledCardSection>
    </SettledCard>
  );
}

function PresetChoice({
  candidate,
  servers,
  connect
}: {
  candidate: Extract<CapabilityCandidate, { kind: "mcp_preset" }>;
  servers: McpServer[] | null;
  connect: typeof connectMcpPreset;
}) {
  const { busy: connecting, run } = useMutationState();
  const state = presetConnectionState(servers, candidate.id);
  const action = candidateAction(state);

  const start = async () => {
    await run(async () => {
      await connect(candidate.id);
    });
  };

  return (
    <Button
      variant="bare"
      className="board-capability__choice"
      {...CORNER.fill}
      data-state={state}
      disabled={!action.interactive || connecting}
      onClick={() => void start()}
    >
      <span className="board-capability__mark">
        <Plug size={ICON.SM} aria-hidden />
      </span>
      <span className="board-capability__text">
        <span className="board-capability__title">{candidate.title}</span>
        {candidate.description && (
          <span className="board-capability__detail">{candidate.description}</span>
        )}
      </span>
      <span className="board-capability__action">
        {connecting ? "Opening…" : action.label}
        {action.interactive && !connecting && <ChevronRight size={ICON.XS} aria-hidden />}
      </span>
    </Button>
  );
}

function CustomChoice({
  candidate,
  servers,
  connect,
  onDecline,
  onOpen
}: {
  candidate: Extract<CapabilityCandidate, { kind: "mcp_custom" }>;
  servers: McpServer[] | null;
  connect: typeof connectMcpServer;
  onDecline: (() => void) | undefined;
  onOpen: () => void;
}) {
  const { busy: connecting, run } = useMutationState();
  const url = splitUrl(candidate.url);
  const state = urlConnectionState(servers, candidate.url);
  const connectLabel =
    state === CANDIDATE_CONNECTION_STATE.needsAuth ? MCP_SIGN_IN_ACTION : "Connect";

  const start = async (auth: "oauth" | "none") => {
    await run(async () => {
      await connect({ name: candidate.title, url: candidate.url, auth });
    });
  };

  return (
    <div className="board-capability__choice" {...CORNER.fill} data-static="" data-state={state}>
      <span className="board-capability__mark">
        <Plug size={ICON.SM} aria-hidden />
      </span>
      <span className="board-capability__text">
        <span className="board-capability__title">{candidate.title}</span>
        <span className="board-capability__url">
          <span className="board-capability__origin">{url.origin}</span>
          {url.rest && <span className="board-capability__path">{url.rest}</span>}
        </span>
        <span className="board-capability__detail">
          Arden can&apos;t check that this server is safe.
        </span>
      </span>
      <span className="board-capability__action">
        {onDecline !== undefined && (
          <Button size="sm" variant="quiet" onClick={onDecline}>
            Not now
          </Button>
        )}
        {candidate.auth === MCP_AUTH_MODE.headers ? (
          <Button size="sm" onClick={onOpen}>
            Add in Settings
          </Button>
        ) : (
          <Button
            size="sm"
            variant="primary"
            disabled={connecting}
            onClick={() => void start(candidate.auth === MCP_AUTH_MODE.none ? "none" : "oauth")}
          >
            {connecting ? "Opening…" : connectLabel}
          </Button>
        )}
      </span>
    </div>
  );
}

function splitUrl(raw: string): { origin: string; rest: string } {
  try {
    const url = new URL(raw);
    return { origin: url.host, rest: `${url.pathname}${url.search}`.replace(/\/$/, "") };
  } catch {
    return { origin: raw, rest: "" };
  }
}
