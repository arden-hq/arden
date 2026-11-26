import { modelIdOf, nameText, spaceIdOf } from "@arden-hq/protocol/sessions";
import { sessionById } from "@/stores/session-sets";
import { serverConfigRemote, serverModelsRemote } from "@/stores/server-lists";
import { useStore } from "@/stores/index";
import { DESTINATION_KIND, type Destination } from "@/domain/approval/automationApproval";
import { pickModelName } from "@/components/domain/modelPickerOptions";
import { isMentionableChat } from "@/domain/chat/sessionPresentation";
import type { MenuEntry } from "@/lib/menu/model";

const OFFERED_CHATS = 4;

export function useDestinationEntries({
  current,
  requested,
  chatName,
  sessionId,
  onPick
}: {
  current: Destination;
  requested: Destination;
  chatName: string | null;
  sessionId: string | undefined;
  onPick: (destination: Destination) => void;
}): MenuEntry[] {
  const sessions = useStore((state) => state.sessions);
  const spaces = useStore((state) => state.spaces.recordsById);
  const here = sessionId ?? null;
  const others = sessions
    .filter((session) => session.session_id !== here && isMentionableChat(session))
    .slice(0, OFFERED_CHATS);
  const offered =
    requested.kind === DESTINATION_KIND.chat &&
    !others.some((session) => session.public_ref === requested.ref)
      ? [{ ref: requested.ref, name: requested.ref, space: undefined }]
      : [];
  const rows = [
    ...offered,
    ...others.map((session) => ({
      ref: session.public_ref ?? "",
      name: nameText(session.name) ?? "Untitled chat",
      space:
        spaceIdOf(session.space) === null ? undefined : spaces[spaceIdOf(session.space) ?? ""]?.name
    }))
  ];
  return [
    { id: "dest-head", type: "heading", label: "Where each run’s report goes" },
    {
      id: "current",
      label: chatName ? `This chat, ${chatName}` : "This chat",
      hint: "Reports here; shares this chat’s action mode",
      checked: current.kind === DESTINATION_KIND.current,
      run: () => onPick({ kind: "current" })
    },
    {
      id: "own",
      label: "Its own chat",
      hint: "A chat of its own under Automations",
      checked: current.kind === DESTINATION_KIND.own,
      run: () => onPick({ kind: "own" })
    },
    ...rows.map((row) => ({
      id: `chat:${row.ref}`,
      label: row.name,
      suffix: row.space,
      hint: "Reports there; shares that chat’s action mode",
      checked: current.kind === DESTINATION_KIND.chat && current.ref === row.ref,
      run: () => onPick({ kind: "chat", ref: row.ref })
    }))
  ];
}

export function useModelEntries({
  current,
  requested,
  sessionId,
  onPick
}: {
  current: string | null;
  requested: string | null;
  sessionId: string | undefined;
  onPick: (model: string | null) => void;
}): MenuEntry[] {
  const catalog = serverModelsRemote.useValue();
  const config = serverConfigRemote.useValue();
  const chatModel = useStore((state) => {
    const session = sessionById(state.sessions, sessionId ?? state.currentSessionId);
    return session === undefined ? null : modelIdOf(session.chat_model);
  });
  const background = config?.models.roles.background.modelId ?? null;
  const thisChat = chatModel ?? config?.models.chat.modelId ?? null;
  const choices = [...new Set([thisChat, requested].filter((model) => model !== null))];
  return [
    { id: "model-head", type: "heading", label: "Model for its runs" },
    {
      id: "background",
      label: background ? `${pickModelName(background, catalog)}, Background` : "Background model",
      hint: "The Background role’s model",
      checked: current === null,
      run: () => onPick(null)
    },
    ...choices.map((model) => ({
      id: model,
      label: pickModelName(model, catalog),
      hint: model === thisChat ? "This chat’s model" : "The model Arden proposed",
      checked: current === model,
      run: () => onPick(model)
    }))
  ];
}
