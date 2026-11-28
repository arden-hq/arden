import { useState, type ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent, useReducedMotionConfig } from "motion/react";
import type {
  CapabilityCandidate,
  CapabilityProposal,
  ConnectionArrival
} from "@arden-hq/protocol/chat";
import { MCP_SIGN_IN_ACTION, type McpServer } from "@arden-hq/protocol/mcp";
import { connectMcpPreset, connectMcpServer } from "@/actions/connections";
import { navigateToAppDestinationRef } from "@/actions/navigation";
import { declineMcpOffer, listMcpOffers, type McpOfferRecord } from "@/api/mcp";
import { DESTINATION_ICONS } from "@/components/domain/DestinationLink";
import { Check, ChevronRight, Plug } from "@/components/icons";
import { Stack } from "@/components/layout/Layout";
import { CORNER } from "@/components/layout/corners";
import { stackAttributes } from "@/components/layout/stackAttributes";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { CardContent, CardHead } from "@/components/ui/CardParts";
import { InlineError } from "@/components/ui/InlineError";
import { ListRow } from "@/components/ui/ListRow";
import {
  ChoicePills,
  SettledCard,
  SettledCardPart,
  SettledCardSection
} from "@/components/ui/SettledCard";
import { ChatGroupSource } from "@/domain/chat/ChatGroupSource";
import type { ConversationCardOf } from "@/features/chat/lib/turnPhases";
import { useMutationState } from "@/hooks/useMutationState";
import { settledClock } from "@/lib/format/format";
import {
  DISSOLVE_OUT,
  EXIT_FAST,
  MOTION,
  REDUCED_SETTLED,
  RISE_IN,
  RISE_SETTLED,
  ROUTE_FADE_TRANSITION
} from "@/lib/motion/tokens";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { ICON } from "@/lib/theme/icons";
import { useStore, type UiMessage } from "@/stores";
import {
  candidateAction,
  connectedCandidateTitle,
  presetConnectionState,
  urlConnectionState
} from "@/stores/mcp-connections";
import { UI_ROLE } from "@/stores/message-types";
import { useOpenedNavigationStore, type NavigationRequest } from "@/stores/navigation-request";
import { mcpServersRemote, useMcpServers } from "@/stores/server-lists";
import type { ConversationExtensionKey } from "@/stores/tool-result-extensions";
import { transcriptDisplayMeta } from "@/stores/transcript-display";

const CARDS: {
  readonly [K in ConversationExtensionKey]: (card: ConversationCardOf<K>) => ReactNode;
} = {
  capabilityProposal: ({ id, value }) => <CapabilityCard toolCallId={id} proposal={value} />,
  navigationRequest: ({ id, value }) => <RedirectCard toolCallId={id} request={value} />,
  chatSent: () => null
};

export function ConversationCardView<K extends ConversationExtensionKey>({
  card,
  messageId
}: {
  readonly card: ConversationCardOf<K>;
  readonly messageId: string;
}): React.ReactNode {
  const message = useStore((state) => state.messages.get(messageId));
  const content = CARDS[card.key](card);
  if (message === undefined) return content;
  return (
    <ChatGroupSource mark={transcriptDisplayMeta(message).groupMark}>{content}</ChatGroupSource>
  );
}

const CONNECTION_INDEXES = new WeakMap<
  ReadonlyMap<string, UiMessage>,
  Map<string, ConnectionArrival>
>();

function answersIn(messages: ReadonlyMap<string, UiMessage>): Map<string, ConnectionArrival> {
  const cached = CONNECTION_INDEXES.get(messages);
  if (cached !== undefined) return cached;
  const index = new Map<string, ConnectionArrival>();
  for (const message of messages.values()) {
    if (message.role === UI_ROLE.user && message.connection !== null)
      index.set(message.connection.tool_call_id, message.connection);
  }
  CONNECTION_INDEXES.set(messages, index);
  return index;
}

function CapabilityCard({
  toolCallId,
  proposal
}: {
  toolCallId: string;
  proposal: CapabilityProposal;
}) {
  const openPanel = useStore((s) => s.openPanel);
  const servers = useMcpServers();
  const sessionId = useStore((s) => s.currentSessionId);
  const answer = useStore((state) => answersIn(state.messages).get(toolCallId));
  const remoteServers = mcpServersRemote.useValue();
  const [record, setRecord] = useState<McpOfferRecord | null | undefined>(undefined);
  useAsyncWork(
    (signal) => {
      if (sessionId === null) return;
      return listMcpOffers(sessionId)
        .then((offers) => {
          if (!signal.aborted)
            setRecord(offers.find((offer) => offer.tool_call_id === toolCallId) ?? null);
        })
        .catch(() => {});
    },
    [sessionId, toolCallId, remoteServers]
  );
  const [justDeclined, setJustDeclined] = useState(false);
  const [seenOpen, setSeenOpen] = useState(false);
  const liveTitle =
    record === null ? connectedCandidateTitle(servers, proposal.candidates) : undefined;
  const answered =
    answer !== undefined ||
    justDeclined ||
    (record !== undefined && record !== null && record.outcome !== "open") ||
    liveTitle !== undefined;
  if (!answered && !seenOpen) setSeenOpen(true);

  if (answered) {
    const title = answer?.server ?? liveTitle ?? proposal.candidates.map((c) => c.title).join(", ");
    let chosen = liveTitle;
    if (record?.outcome === "connected") chosen = title;
    if (answer?.outcome === "connected") chosen = answer.server;
    const outcome: NonNullable<McpOfferRecord["outcome"]> =
      answer?.outcome ?? record?.outcome ?? (liveTitle === undefined ? "declined" : "connected");
    const at = answer?.offered_at ?? record?.offered_at;
    return (
      <SettledCard fresh={seenOpen}>
        <SettledCardSection>
          {outcome === "expired" && (
            <SettledCardPart kind="note">
              <p className="ask-fold__note my-0 text-muted [font:var(--type-meta)]">
                Offer expired
              </p>
            </SettledCardPart>
          )}
          <SettledCardPart kind="question">
            <p className="ask-fold__question my-0 text-muted [font:var(--type-chat-detail)] [text-wrap:pretty]">
              {proposal.need}
              {at !== undefined && (
                <span className="ask-fold__time ms-2 text-muted [font:var(--type-meta)] text-[length:var(--text-metadata)] tabular-nums whitespace-nowrap">
                  Offered {settledClock(at)}
                </span>
              )}
              {answer?.at !== undefined && (
                <span className="ask-fold__time ms-2 text-muted [font:var(--type-meta)] text-[length:var(--text-metadata)] tabular-nums whitespace-nowrap">
                  Answered {settledClock(answer.at)}
                </span>
              )}
            </p>
          </SettledCardPart>
          <ChoicePills
            pills={[
              ...proposal.candidates.map((c) => ({ label: c.title, chosen: c.title === chosen })),
              { label: "Not now", chosen: outcome === "declined" }
            ]}
          />
        </SettledCardSection>
      </SettledCard>
    );
  }
  const decline = () => {
    if (sessionId === null) return;
    setJustDeclined(true);
    void declineMcpOffer(sessionId, toolCallId).catch(() => setJustDeclined(false));
  };
  const openIntegrations = () => openPanel({ panel: "settings", tab: "integrations" });
  return (
    <section
      className="board-capability surface-panel"
      data-surface-level="3"
      {...CORNER.shell}
      aria-label="Connection required"
    >
      <div>
        <CardHead
          title={
            <div className="grid gap-1">
              <strong className="[font:var(--type-chat-title)] font-semibold">
                Choose a connection
              </strong>
              <p className="my-0 text-muted leading-[var(--leading-reading)]">{proposal.need}</p>
            </div>
          }
        />
      </div>
      <CardContent kind="security">
        <Stack as="ul" gap="xs">
          {proposal.candidates.map((candidate) => (
            <li key={candidate.id}>
              {candidate.kind === "mcp_preset" ? (
                <PresetChoice candidate={candidate} servers={servers} />
              ) : (
                <CustomChoice
                  candidate={candidate}
                  servers={servers}
                  onDecline={record === null || record === undefined ? undefined : decline}
                  onOpen={openIntegrations}
                />
              )}
            </li>
          ))}
        </Stack>
      </CardContent>
    </section>
  );
}

function PresetChoice({
  candidate,
  servers
}: {
  candidate: Extract<CapabilityCandidate, { kind: "mcp_preset" }>;
  servers: McpServer[] | null;
}) {
  const { busy: connecting, run } = useMutationState();
  const state = presetConnectionState(servers, candidate.id);
  const action = candidateAction(state);
  return (
    <ListRow
      as="button"
      data-state={state}
      disabled={!action.interactive || connecting}
      onClick={() => void run(() => connectMcpPreset(candidate.id))}
      lead={<Plug size={ICON.SM} aria-hidden />}
      label={candidate.title}
      detail={candidate.description}
      wrap
      meta={
        <span {...stackAttributes({ row: true, nowrap: true, gap: "xs" })}>
          {connecting ? "Opening…" : action.label}
          {action.interactive && !connecting && <ChevronRight size={ICON.XS} aria-hidden />}
        </span>
      }
    />
  );
}

function CustomChoice({
  candidate,
  servers,
  onDecline,
  onOpen
}: {
  candidate: Extract<CapabilityCandidate, { kind: "mcp_custom" }>;
  servers: McpServer[] | null;
  onDecline: (() => void) | undefined;
  onOpen: () => void;
}) {
  const { busy: connecting, run } = useMutationState();
  const url = splitUrl(candidate.url);
  const state = urlConnectionState(servers, candidate.url);
  const connectLabel = state === "needs_auth" ? MCP_SIGN_IN_ACTION : "Connect";
  return (
    <Stack gap="hair">
      <ListRow
        data-state={state}
        lead={<Plug size={ICON.SM} aria-hidden />}
        label={candidate.title}
        detail={
          <>
            <strong>{url.origin}</strong>
            {url.rest}
            <br />
            Arden can&apos;t check that this server is safe.
          </>
        }
        wrap
      />
      <Stack row end gap="hair">
        {onDecline !== undefined && (
          <Button size="sm" variant="quiet" onClick={onDecline}>
            Not now
          </Button>
        )}
        {candidate.auth === "headers" ? (
          <Button size="sm" onClick={onOpen}>
            Add in Settings
          </Button>
        ) : (
          <Button
            size="sm"
            variant="primary"
            disabled={connecting}
            onClick={() =>
              void run(() =>
                connectMcpServer({
                  name: candidate.title,
                  url: candidate.url,
                  auth: candidate.auth === "none" ? "none" : "oauth"
                })
              )
            }
          >
            {connecting ? "Opening…" : connectLabel}
          </Button>
        )}
      </Stack>
    </Stack>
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

type RedirectState =
  | { phase: "offered" }
  | { phase: "opened" }
  | { phase: "dismissed" }
  | { phase: "unavailable"; error: string };

function usePhaseMotion() {
  const reducedMotion = useReducedMotionConfig();
  return {
    initial: reducedMotion ? { opacity: 0 } : RISE_IN,
    animate: reducedMotion ? REDUCED_SETTLED : RISE_SETTLED,
    exit: reducedMotion
      ? { opacity: 0, transition: { duration: MOTION.reduced } }
      : { ...DISSOLVE_OUT, transition: EXIT_FAST },
    transition: reducedMotion ? { duration: MOTION.reduced } : ROUTE_FADE_TRANSITION
  };
}

function RedirectOfferCard({
  request,
  error,
  onOpen,
  onDismiss
}: {
  request: NavigationRequest;
  error?: string | undefined;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const phaseMotion = usePhaseMotion();
  const isPresent = useIsPresent();
  const Icon = DESTINATION_ICONS[request.destination.kind];
  return (
    <motion.section
      className="@container"
      aria-label="Suggested destination"
      aria-hidden={!isPresent || undefined}
      inert={!isPresent || undefined}
      {...phaseMotion}
    >
      <div className="chat-card grid grid-cols-[calc(var(--space-5)+var(--space-0-5))_minmax(0,1fr)_auto] @max-sm:grid-cols-[calc(var(--space-5)+var(--space-0-5))_minmax(0,1fr)] items-start gap-x-2 gap-y-1 rounded-panel border border-line">
        <span className="grid h-4 w-4 place-items-center rounded-icon bg-surface-soft text-muted">
          <Icon size={ICON.XS} aria-hidden />
        </span>
        <span className="chat-card-title col-start-2 min-w-0 break-words">{request.label}</span>
        {error && (
          <div className="col-[2/-1] [overflow-wrap:anywhere]">
            <InlineError tone="muted">{error}</InlineError>
          </div>
        )}
        <div className="col-start-3 row-start-1 row-span-2 self-center flex gap-2 ms-2 @max-sm:col-start-2 @max-sm:row-auto @max-sm:justify-start @max-sm:ms-0 @max-sm:mt-1">
          <Button variant="quiet" size="sm" onClick={onDismiss}>
            Dismiss
          </Button>
          {!error && (
            <Button variant="primary" size="sm" onClick={onOpen}>
              Open
            </Button>
          )}
        </div>
      </div>
    </motion.section>
  );
}

function RedirectCard({
  toolCallId,
  request
}: {
  toolCallId?: string;
  request: NavigationRequest;
}) {
  const [picked, setState] = useState<RedirectState>({ phase: "offered" });
  const phaseMotion = usePhaseMotion();
  const openedLive = useOpenedNavigationStore(
    (s) => toolCallId !== undefined && s.toolCallIds.has(toolCallId)
  );
  const state: RedirectState =
    openedLive && picked.phase === "offered" ? { phase: "opened" } : picked;
  const take = async () => {
    const result = await navigateToAppDestinationRef(request.destination);
    setState(result.ok ? { phase: "opened" } : { phase: "unavailable", error: result.error });
  };
  return (
    <AnimatePresence mode="wait" initial={false}>
      {state.phase === "opened" && (
        <motion.div key="opened" className="flex" {...phaseMotion}>
          <Badge tone="neutral" icon={<Check size={ICON.XS} aria-hidden />}>
            Opened, {request.label}
          </Badge>
        </motion.div>
      )}
      {state.phase !== "opened" && state.phase !== "dismissed" && (
        <RedirectOfferCard
          key="offer"
          request={request}
          error={state.phase === "unavailable" ? state.error : undefined}
          onOpen={() => void take()}
          onDismiss={() => setState({ phase: "dismissed" })}
        />
      )}
    </AnimatePresence>
  );
}
